#define _POSIX_C_SOURCE 200809L
#include "tl_llvm_runtime.h"

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>

#if !defined(__wasi__) && !defined(_WIN32)
#define TL_HAVE_PTHREADS 1
#include <arpa/inet.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/types.h>
#include <unistd.h>
#include <dlfcn.h>
#elif !defined(__wasi__)
#define TL_HAVE_PTHREADS 0
#include <unistd.h>
#else
#define TL_HAVE_PTHREADS 0
#endif

#if defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L && !defined(__STDC_NO_THREADS__)
#define TL_THREAD_LOCAL _Thread_local
#else
#define TL_THREAD_LOCAL
#endif

/* ============================================================================
 * 1. Frame Bump Arena Allocator
 *    Nested tl_frame_begin() / tl_frame_end() rewind transient allocations
 *    without touching long-lived malloc-backed program/world state.
 * ============================================================================ */

#define TL_ARENA_DEFAULT_CAP (1024u * 1024u) /* 1 MiB per chunk */
#define TL_MAX_FRAME_DEPTH 64

typedef struct TLArenaChunk {
  uint8_t* data;
  size_t cap;
  size_t used;
  struct TLArenaChunk* next;
} TLArenaChunk;

typedef struct {
  TLArenaChunk* chunk;
  size_t used;
  size_t box_mark;
} TLFrameMark;

typedef struct {
  TLArenaChunk* arena_head;
  TLArenaChunk* arena_cur;
  TLFrameMark frame_stack[TL_MAX_FRAME_DEPTH];
  int frame_depth;
  void** frame_boxes;
  size_t frame_boxes_len;
  size_t frame_boxes_cap;
  char net_last_error[512];
  unsigned int rng_state;
  int rng_seeded;
} TLThreadState;

static TL_THREAD_LOCAL TLThreadState tls_state = { 0 };

/* Pointer registry so we never read past short LLVM C string literals (e.g. "") */
typedef enum {
  TL_OBJ_NONE = 0,
  TL_OBJ_DOUBLE = 1,
  TL_OBJ_BOOL = 2,
  TL_OBJ_RECORD = 3,
  TL_OBJ_CLOSURE = 4,
  TL_OBJ_CELL = 5,
  TL_OBJ_ENV = 6,
  TL_OBJ_ADT = 7,
  TL_OBJ_ARRAY = 8,
  TL_OBJ_NUM_ARRAY = 9,
  TL_OBJ_MAP = 10,
  TL_OBJ_SET = 11,
  TL_OBJ_FUTURE = 12,
  TL_OBJ_THREAD = 13,
  TL_OBJ_CHANNEL = 14,
  TL_OBJ_MUTEX = 15,
  TL_OBJ_ATOMIC = 16,
  TL_OBJ_HTTP_SERVER = 17
} TLObjKind;

typedef struct {
  void* ptr;
  uint8_t kind;
  uint8_t in_frame;
  uint32_t cap;
} TLObjEntry;

static TLObjEntry* g_obj_table = NULL;
static size_t g_obj_cap = 0;
static size_t g_obj_count = 0;
static size_t g_obj_used = 0;

#if TL_HAVE_PTHREADS
static pthread_mutex_t g_obj_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t g_net_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t g_runtime_mutex = PTHREAD_MUTEX_INITIALIZER;
#define TL_OBJ_LOCK() pthread_mutex_lock(&g_obj_mutex)
#define TL_OBJ_UNLOCK() pthread_mutex_unlock(&g_obj_mutex)
#define TL_NET_LOCK() pthread_mutex_lock(&g_net_mutex)
#define TL_NET_UNLOCK() pthread_mutex_unlock(&g_net_mutex)
#else
#define TL_OBJ_LOCK() ((void)0)
#define TL_OBJ_UNLOCK() ((void)0)
#define TL_NET_LOCK() ((void)0)
#define TL_NET_UNLOCK() ((void)0)
#endif

static size_t ptr_hash(void* p) {
  uint64_t x = (uint64_t)(uintptr_t)p;
  x ^= x >> 33;
  x *= 0xff51afd7ed558ccdULL;
  x ^= x >> 33;
  x *= 0xc4ceb9fe1a85ec53ULL;
  x ^= x >> 33;
  return (size_t)x;
}

static void obj_table_rehash_locked(size_t new_cap) {
  TLObjEntry* new_tbl = (TLObjEntry*)calloc(new_cap, sizeof(TLObjEntry));
  if (!new_tbl) {
    fprintf(stderr, "TypeLang runtime: out of memory growing object table\n");
    abort();
  }
  size_t live = 0;
  for (size_t i = 0; i < g_obj_cap; i++) {
    if (g_obj_table[i].ptr != NULL && g_obj_table[i].ptr != (void*)(uintptr_t)1) {
      size_t idx = ptr_hash(g_obj_table[i].ptr) & (new_cap - 1u);
      while (new_tbl[idx].ptr != NULL) {
        idx = (idx + 1u) & (new_cap - 1u);
      }
      new_tbl[idx] = g_obj_table[i];
      live++;
    }
  }
  free(g_obj_table);
  g_obj_table = new_tbl;
  g_obj_cap = new_cap;
  g_obj_count = live;
  g_obj_used = live;
}

static void obj_table_grow_locked(void) {
  size_t new_cap;
  if (g_obj_cap == 0) {
    new_cap = 1024u;
  } else if (g_obj_count * 10u < g_obj_cap * 4u) {
    new_cap = g_obj_cap;
  } else {
    new_cap = g_obj_cap * 2u;
  }
  obj_table_rehash_locked(new_cap);
}

static TLObjEntry* obj_find_entry_locked(const void* ptr) {
  if (!ptr || g_obj_cap == 0) return NULL;
  size_t idx = ptr_hash((void*)ptr) & (g_obj_cap - 1u);
  while (g_obj_table[idx].ptr != NULL) {
    if (g_obj_table[idx].ptr == ptr) {
      return &g_obj_table[idx];
    }
    idx = (idx + 1u) & (g_obj_cap - 1u);
  }
  return NULL;
}

static void obj_register_with_cap(void* ptr, TLObjKind kind, bool in_frame, uint32_t cap) {
  if (!ptr) return;
  TL_OBJ_LOCK();
  if (g_obj_cap == 0 || (g_obj_used + 1u) * 10u >= g_obj_cap * 7u) {
    obj_table_grow_locked();
  }
  size_t idx = ptr_hash(ptr) & (g_obj_cap - 1u);
  size_t tomb = (size_t)-1;
  bool found = false;
  while (g_obj_table[idx].ptr != NULL) {
    if (g_obj_table[idx].ptr == ptr) {
      g_obj_table[idx].kind = (uint8_t)kind;
      g_obj_table[idx].in_frame = in_frame ? 1u : 0u;
      if (cap > 0u) g_obj_table[idx].cap = cap;
      found = true;
      break;
    }
    if (g_obj_table[idx].ptr == (void*)(uintptr_t)1 && tomb == (size_t)-1) {
      tomb = idx;
    }
    idx = (idx + 1u) & (g_obj_cap - 1u);
  }
  if (!found) {
    size_t target = tomb != (size_t)-1 ? tomb : idx;
    if (tomb == (size_t)-1) g_obj_used++;
    g_obj_table[target].ptr = ptr;
    g_obj_table[target].kind = (uint8_t)kind;
    g_obj_table[target].in_frame = in_frame ? 1u : 0u;
    g_obj_table[target].cap = cap;
    g_obj_count++;
  }
  TL_OBJ_UNLOCK();

  if (in_frame && !found) {
    if (tls_state.frame_boxes_len == tls_state.frame_boxes_cap) {
      size_t nc = tls_state.frame_boxes_cap == 0 ? 512u : tls_state.frame_boxes_cap * 2u;
      void** np = (void**)realloc(tls_state.frame_boxes, nc * sizeof(void*));
      if (!np) {
        fprintf(stderr, "TypeLang runtime: out of memory growing frame tracker\n");
        abort();
      }
      tls_state.frame_boxes = np;
      tls_state.frame_boxes_cap = nc;
    }
    tls_state.frame_boxes[tls_state.frame_boxes_len++] = ptr;
  }
}

static void obj_register(void* ptr, TLObjKind kind, bool in_frame) {
  obj_register_with_cap(ptr, kind, in_frame, 0u);
}

static void obj_unregister_batch_locked(void** ptrs, size_t count) {
  for (size_t i = 0; i < count; i++) {
    TLObjEntry* e = obj_find_entry_locked(ptrs[i]);
    if (e) {
      e->ptr = (void*)(uintptr_t)1;
      e->kind = 0;
      e->in_frame = 0;
      e->cap = 0u;
      if (g_obj_count > 0) g_obj_count--;
    }
  }
}

static TLObjKind obj_kind_of(const void* ptr) {
  if (!ptr) return TL_OBJ_NONE;
  TL_OBJ_LOCK();
  TLObjEntry* e = obj_find_entry_locked(ptr);
  TLObjKind k = e ? (TLObjKind)e->kind : TL_OBJ_NONE;
  TL_OBJ_UNLOCK();
  return k;
}

static TLObjKind obj_lookup_info(const void* ptr, bool* out_in_frame, uint32_t* out_cap) {
  if (!ptr) {
    if (out_in_frame) *out_in_frame = false;
    if (out_cap) *out_cap = 0u;
    return TL_OBJ_NONE;
  }
  TL_OBJ_LOCK();
  TLObjEntry* e = obj_find_entry_locked(ptr);
  TLObjKind k = e ? (TLObjKind)e->kind : TL_OBJ_NONE;
  if (out_in_frame) *out_in_frame = e ? (e->in_frame != 0u) : false;
  if (out_cap) *out_cap = e ? e->cap : 0u;
  TL_OBJ_UNLOCK();
  return k;
}

static void obj_set_cap(const void* ptr, uint32_t cap) {
  if (!ptr) return;
  TL_OBJ_LOCK();
  TLObjEntry* e = obj_find_entry_locked(ptr);
  if (e) e->cap = cap;
  TL_OBJ_UNLOCK();
}

static TLArenaChunk* arena_new_chunk(size_t min_cap) {
  size_t cap = min_cap > TL_ARENA_DEFAULT_CAP ? min_cap : TL_ARENA_DEFAULT_CAP;
  TLArenaChunk* c = (TLArenaChunk*)malloc(sizeof(TLArenaChunk));
  if (!c) {
    fprintf(stderr, "TypeLang runtime: out of memory allocating arena chunk\n");
    abort();
  }
  c->data = (uint8_t*)malloc(cap);
  if (!c->data) {
    fprintf(stderr, "TypeLang runtime: out of memory allocating arena buffer\n");
    abort();
  }
  c->cap = cap;
  c->used = 0;
  c->next = NULL;
  return c;
}

static bool tl_ptr_in_current_arena(const void* p) {
  if (!p) return false;
  uintptr_t addr = (uintptr_t)p;
  for (TLArenaChunk* c = tls_state.arena_head; c != NULL; c = c->next) {
    uintptr_t lo = (uintptr_t)c->data;
    uintptr_t hi = lo + (uintptr_t)c->cap;
    if (addr >= lo && addr < hi) return true;
  }
  return false;
}

#if TL_HAVE_PTHREADS
static void tl_thread_arena_cleanup(void) {
  if (tls_state.frame_boxes_len > 0u) {
    TL_OBJ_LOCK();
    obj_unregister_batch_locked(tls_state.frame_boxes, tls_state.frame_boxes_len);
    TL_OBJ_UNLOCK();
    tls_state.frame_boxes_len = 0u;
  }
  free(tls_state.frame_boxes);
  tls_state.frame_boxes = NULL;
  tls_state.frame_boxes_cap = 0u;
  TLArenaChunk* c = tls_state.arena_head;
  while (c != NULL) {
    TLArenaChunk* nxt = c->next;
    free(c->data);
    free(c);
    c = nxt;
  }
  tls_state.arena_head = NULL;
  tls_state.arena_cur = NULL;
  tls_state.frame_depth = 0;
}
#endif

void tl_frame_begin(void) {
  if (!tls_state.arena_head) {
    tls_state.arena_head = arena_new_chunk(TL_ARENA_DEFAULT_CAP);
    tls_state.arena_cur = tls_state.arena_head;
  }
  if (tls_state.frame_depth >= TL_MAX_FRAME_DEPTH) {
    fprintf(stderr, "TypeLang runtime: frame arena nesting exceeded (%d)\n", TL_MAX_FRAME_DEPTH);
    abort();
  }
  tls_state.frame_stack[tls_state.frame_depth].chunk = tls_state.arena_cur;
  tls_state.frame_stack[tls_state.frame_depth].used = tls_state.arena_cur->used;
  tls_state.frame_stack[tls_state.frame_depth].box_mark = tls_state.frame_boxes_len;
  tls_state.frame_depth++;
}

void tl_frame_end(void) {
  if (tls_state.frame_depth <= 0) return;
  tls_state.frame_depth--;
  TLFrameMark mark = tls_state.frame_stack[tls_state.frame_depth];

  if (tls_state.frame_boxes_len > mark.box_mark) {
    TL_OBJ_LOCK();
    obj_unregister_batch_locked(
      tls_state.frame_boxes + mark.box_mark,
      tls_state.frame_boxes_len - mark.box_mark
    );
    TL_OBJ_UNLOCK();
  }
  tls_state.frame_boxes_len = mark.box_mark;

  mark.chunk->used = mark.used;
  for (TLArenaChunk* c = mark.chunk->next; c != NULL; c = c->next) {
    c->used = 0;
  }
  tls_state.arena_cur = mark.chunk;
}

void* tl_frame_alloc(size_t size) {
  if (size == 0) size = 8;
  size_t aligned = (size + 7u) & ~((size_t)7u);
  if (!tls_state.arena_head) {
    tls_state.arena_head = arena_new_chunk(aligned);
    tls_state.arena_cur = tls_state.arena_head;
  }
  while (tls_state.arena_cur->used + aligned > tls_state.arena_cur->cap) {
    if (!tls_state.arena_cur->next) {
      tls_state.arena_cur->next = arena_new_chunk(aligned);
    }
    tls_state.arena_cur = tls_state.arena_cur->next;
    tls_state.arena_cur->used = 0;
  }
  void* ptr = tls_state.arena_cur->data + tls_state.arena_cur->used;
  tls_state.arena_cur->used += aligned;
  memset(ptr, 0, size);
  return ptr;
}

size_t tl_frame_bytes_used(void) {
  size_t total = 0;
  for (TLArenaChunk* c = tls_state.arena_head; c != NULL; c = c->next) {
    total += c->used;
  }
  return total;
}

static void* tl_alloc_zero(size_t size, bool* out_in_frame) {
  if (tls_state.frame_depth > 0) {
    if (out_in_frame) *out_in_frame = true;
    return tl_frame_alloc(size);
  }
  if (out_in_frame) *out_in_frame = false;
  void* p = calloc(1, size == 0 ? 1 : size);
  if (!p) {
    fprintf(stderr, "TypeLang runtime: out of memory\n");
    abort();
  }
  return p;
}

static char* tl_strdup_scoped(const char* s) {
  if (!s) s = "";
  size_t n = strlen(s);
  char* out = (char*)tl_alloc_zero(n + 1u, NULL);
  memcpy(out, s, n + 1u);
  return out;
}

/* ============================================================================
 * 2. Runtime Object Structs
 * ============================================================================ */

typedef struct {
  double value;
} TLBoxDouble;

typedef struct {
  bool value;
} TLBoxBool;

#define TL_RECORD_INLINE_CAP 4u

typedef struct {
  char* key;
  void* val;
} TLRecordEntry;

typedef struct {
  TLRecordEntry* entries;
  size_t len;
  size_t cap;
  bool in_frame;
  TLRecordEntry inline_entries[TL_RECORD_INLINE_CAP];
} TLRecord;

typedef struct {
  void** slots;
  int32_t count;
} TLEnv;

typedef struct {
  void* val;
} TLCell;

typedef struct {
  void* fn_ptr;
  void* env;
  bool is_fn_ref;
  bool is_method;
} TLClosure;

/* Matches LLVM %struct.Array = type { i32, ptr } on both LP64 and wasm32 */
typedef struct {
  int32_t len;
  void** data;
} TLArray;

/* Binary-compatible header { int32_t len; double* data; } storing raw unboxed doubles */
typedef struct {
  int32_t len;
  double* data;
} TLNumArray;

/* ============================================================================
 * 3. Boxing / Unboxing / Equality / Formatting
 * ============================================================================ */

void* _tl_box_double(double v) {
  bool in_frame = false;
  TLBoxDouble* b = (TLBoxDouble*)tl_alloc_zero(sizeof(TLBoxDouble), &in_frame);
  b->value = v;
  obj_register(b, TL_OBJ_DOUBLE, in_frame);
  return b;
}

void* _tl_box_bool(bool b) {
  bool in_frame = false;
  TLBoxBool* box = (TLBoxBool*)tl_alloc_zero(sizeof(TLBoxBool), &in_frame);
  box->value = b;
  obj_register(box, TL_OBJ_BOOL, in_frame);
  return box;
}

typedef struct {
  int32_t tag;
  int32_t arity;
  const char* ctor_name;
  void** fields;
} TLAdt;

double _tl_unbox_double(void* p) {
  if (!p) return 0.0;
  TLObjKind k = obj_kind_of(p);
  if (k == TL_OBJ_DOUBLE) return ((TLBoxDouble*)p)->value;
  if (k == TL_OBJ_BOOL) return ((TLBoxBool*)p)->value ? 1.0 : 0.0;
  if (k == TL_OBJ_CELL) return _tl_unbox_double(((TLCell*)p)->val);
  if (k == TL_OBJ_NONE) return strtod((const char*)p, NULL);
  return 0.0;
}

bool _tl_unbox_bool(void* p) {
  if (!p) return false;
  TLObjKind k = obj_kind_of(p);
  if (k == TL_OBJ_BOOL) return ((TLBoxBool*)p)->value;
  if (k == TL_OBJ_DOUBLE) return ((TLBoxDouble*)p)->value != 0.0;
  if (k == TL_OBJ_CELL) return _tl_unbox_bool(((TLCell*)p)->val);
  if (k == TL_OBJ_NONE) return ((const char*)p)[0] != '\0';
  return true;
}

bool _tl_eq_any(void* a, void* b) {
  if (a == b) return true;
  if (!a || !b) return false;
  TLObjKind ka = obj_kind_of(a);
  TLObjKind kb = obj_kind_of(b);
  if (ka == TL_OBJ_DOUBLE && kb == TL_OBJ_DOUBLE) {
    return ((TLBoxDouble*)a)->value == ((TLBoxDouble*)b)->value;
  }
  if (ka == TL_OBJ_BOOL && kb == TL_OBJ_BOOL) {
    return ((TLBoxBool*)a)->value == ((TLBoxBool*)b)->value;
  }
  if (ka == TL_OBJ_ADT && kb == TL_OBJ_ADT) {
    TLAdt* aa = (TLAdt*)a;
    TLAdt* bb = (TLAdt*)b;
    if (aa->tag != bb->tag || aa->arity != bb->arity) return false;
    if (aa->ctor_name && bb->ctor_name && strcmp(aa->ctor_name, bb->ctor_name) != 0) return false;
    for (int32_t i = 0; i < aa->arity; i++) {
      if (!_tl_eq_any(aa->fields[i], bb->fields[i])) return false;
    }
    return true;
  }
  if (ka == TL_OBJ_RECORD && kb == TL_OBJ_RECORD) {
    TLRecord* ra = (TLRecord*)a;
    TLRecord* rb = (TLRecord*)b;
    if (ra->len != rb->len) return false;
    for (size_t i = 0; i < ra->len; i++) {
      bool found = false;
      for (size_t j = 0; j < rb->len; j++) {
        if (ra->entries[i].key == rb->entries[j].key ||
            strcmp(ra->entries[i].key, rb->entries[j].key) == 0) {
          if (!_tl_eq_any(ra->entries[i].val, rb->entries[j].val)) return false;
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
    return true;
  }
  if (ka == TL_OBJ_NUM_ARRAY && kb == TL_OBJ_NUM_ARRAY) {
    TLNumArray* aa = (TLNumArray*)a;
    TLNumArray* ab = (TLNumArray*)b;
    if (aa->len != ab->len) return false;
    for (int32_t i = 0; i < aa->len; i++) {
      if (aa->data[i] != ab->data[i]) return false;
    }
    return true;
  }
  if ((ka == TL_OBJ_ARRAY || ka == TL_OBJ_NUM_ARRAY) &&
      (kb == TL_OBJ_ARRAY || kb == TL_OBJ_NUM_ARRAY)) {
    int32_t la = (ka == TL_OBJ_NUM_ARRAY) ? ((TLNumArray*)a)->len : ((TLArray*)a)->len;
    int32_t lb = (kb == TL_OBJ_NUM_ARRAY) ? ((TLNumArray*)b)->len : ((TLArray*)b)->len;
    if (la != lb) return false;
    for (int32_t i = 0; i < la; i++) {
      void* va = (ka == TL_OBJ_NUM_ARRAY) ? _tl_box_double(((TLNumArray*)a)->data[i]) : ((TLArray*)a)->data[i];
      void* vb = (kb == TL_OBJ_NUM_ARRAY) ? _tl_box_double(((TLNumArray*)b)->data[i]) : ((TLArray*)b)->data[i];
      if (!_tl_eq_any(va, vb)) return false;
    }
    return true;
  }
  if (ka == TL_OBJ_NONE && kb == TL_OBJ_NONE) {
    return strcmp((const char*)a, (const char*)b) == 0;
  }
  return false;
}

char* _tl_bool_to_string(bool b) {
  return tl_strdup_scoped(b ? "true" : "false");
}

char* to_string(double v) {
  if (v == 0.0) return tl_strdup_scoped("0");
  if (isnan(v)) return tl_strdup_scoped("NaN");
  if (isinf(v)) return tl_strdup_scoped(v > 0.0 ? "Infinity" : "-Infinity");
  char buf[64];
  snprintf(buf, sizeof(buf), "%.15g", v);
  if (strtod(buf, NULL) != v) {
    snprintf(buf, sizeof(buf), "%.16g", v);
    if (strtod(buf, NULL) != v) {
      snprintf(buf, sizeof(buf), "%.17g", v);
    }
  }
  return tl_strdup_scoped(buf);
}

char* _tl_any_to_string(void* p) {
  if (!p) return tl_strdup_scoped("null");
  TLObjKind k = obj_kind_of(p);
  switch (k) {
    case TL_OBJ_DOUBLE:
      return to_string(((TLBoxDouble*)p)->value);
    case TL_OBJ_BOOL:
      return _tl_bool_to_string(((TLBoxBool*)p)->value);
    case TL_OBJ_CELL:
      return _tl_any_to_string(((TLCell*)p)->val);
    case TL_OBJ_RECORD: {
      TLRecord* r = (TLRecord*)p;
      char* out = tl_strdup_scoped("{");
      for (size_t i = 0; i < r->len; i++) {
        if (i > 0) out = concat(out, ", ");
        out = concat(out, r->entries[i].key);
        out = concat(out, ": ");
        out = concat(out, _tl_any_to_string(r->entries[i].val));
      }
      return concat(out, "}");
    }
    case TL_OBJ_ADT: {
      TLAdt* adt = (TLAdt*)p;
      char head[48];
      snprintf(head, sizeof(head), "ADT#%d(", (int)adt->tag);
      char* out = tl_strdup_scoped(head);
      for (int32_t i = 0; i < adt->arity; i++) {
        if (i > 0) out = concat(out, ", ");
        out = concat(out, _tl_any_to_string(adt->fields[i]));
      }
      return concat(out, ")");
    }
    case TL_OBJ_ARRAY: {
      TLArray* a = (TLArray*)p;
      char* out = tl_strdup_scoped("[");
      for (int32_t i = 0; i < a->len; i++) {
        if (i > 0) out = concat(out, ", ");
        out = concat(out, _tl_any_to_string(a->data ? a->data[i] : NULL));
      }
      return concat(out, "]");
    }
    case TL_OBJ_NUM_ARRAY: {
      TLNumArray* a = (TLNumArray*)p;
      char* out = tl_strdup_scoped("[");
      for (int32_t i = 0; i < a->len; i++) {
        if (i > 0) out = concat(out, ", ");
        out = concat(out, to_string(a->data ? a->data[i] : 0.0));
      }
      return concat(out, "]");
    }
    case TL_OBJ_CLOSURE:
      return tl_strdup_scoped("<function>");
    case TL_OBJ_NONE:
      return tl_strdup_scoped((const char*)p);
    case TL_OBJ_ENV:
      return tl_strdup_scoped("<object>");
    case TL_OBJ_MAP:
      return tl_strdup_scoped("<Map>");
    case TL_OBJ_SET:
      return tl_strdup_scoped("<Set>");
    case TL_OBJ_FUTURE:
      return tl_strdup_scoped("<Future>");
    case TL_OBJ_THREAD:
      return tl_strdup_scoped("<ThreadHandle>");
    case TL_OBJ_CHANNEL:
      return tl_strdup_scoped("<Channel>");
    case TL_OBJ_MUTEX:
      return tl_strdup_scoped("<Mutex>");
    case TL_OBJ_ATOMIC:
      return tl_strdup_scoped("<Atomic>");
    case TL_OBJ_HTTP_SERVER:
      return tl_strdup_scoped("<HttpServer>");
  }
  return tl_strdup_scoped("<object>");
}

/* ============================================================================
 * 4. Records & Arrays
 * ============================================================================ */

static void rec_reserve(TLRecord* r, size_t need) {
  if (need <= r->cap) return;
  size_t new_cap = r->cap == 0 ? 8u : r->cap * 2u;
  while (new_cap < need) new_cap *= 2u;
  bool was_inline = (r->entries == r->inline_entries);
  if (r->in_frame) {
    TLRecordEntry* ne = (TLRecordEntry*)tl_frame_alloc(new_cap * sizeof(TLRecordEntry));
    if (r->entries && r->len > 0) {
      memcpy(ne, r->entries, r->len * sizeof(TLRecordEntry));
    }
    r->entries = ne;
    r->cap = new_cap;
  } else if (was_inline || !r->entries) {
    TLRecordEntry* ne = (TLRecordEntry*)malloc(new_cap * sizeof(TLRecordEntry));
    if (!ne) {
      fprintf(stderr, "TypeLang runtime: out of memory growing record\n");
      abort();
    }
    if (r->entries && r->len > 0) {
      memcpy(ne, r->entries, r->len * sizeof(TLRecordEntry));
    }
    r->entries = ne;
    r->cap = new_cap;
  } else {
    TLRecordEntry* ne = (TLRecordEntry*)realloc(r->entries, new_cap * sizeof(TLRecordEntry));
    if (!ne) {
      fprintf(stderr, "TypeLang runtime: out of memory growing record\n");
      abort();
    }
    r->entries = ne;
    r->cap = new_cap;
  }
}

void* _tl_record_new(void) {
  bool in_frame = false;
  TLRecord* r = (TLRecord*)tl_alloc_zero(sizeof(TLRecord), &in_frame);
  r->in_frame = in_frame;
  r->entries = r->inline_entries;
  r->cap = TL_RECORD_INLINE_CAP;
  r->len = 0;
  obj_register(r, TL_OBJ_RECORD, in_frame);
  return r;
}

void* _tl_record_new_static(int32_t count, ...) {
  TLRecord* r = (TLRecord*)_tl_record_new();
  if (count <= 0) return r;
  rec_reserve(r, (size_t)count);
  va_list ap;
  va_start(ap, count);
  for (int32_t i = 0; i < count; i++) {
    const char* key = va_arg(ap, const char*);
    void* val = va_arg(ap, void*);
    r->entries[i].key = (char*)(key ? key : "");
    r->entries[i].val = val;
  }
  va_end(ap);
  r->len = (size_t)count;
  return r;
}

void _tl_record_set(void* rec, const char* key, void* val) {
  if (!rec || !key) return;
  TLRecord* r = (TLRecord*)rec;
  for (size_t i = 0; i < r->len; i++) {
    if (r->entries[i].key == key || strcmp(r->entries[i].key, key) == 0) {
      r->entries[i].val = val;
      return;
    }
  }
  rec_reserve(r, r->len + 1u);
  size_t klen = strlen(key);
  char* kcopy;
  if (r->in_frame) {
    kcopy = (char*)tl_frame_alloc(klen + 1u);
  } else {
    kcopy = (char*)malloc(klen + 1u);
    if (!kcopy) abort();
  }
  memcpy(kcopy, key, klen + 1u);
  r->entries[r->len].key = kcopy;
  r->entries[r->len].val = val;
  r->len++;
}

void _tl_record_set_slot(void* rec, int32_t slot, const char* key, void* val) {
  if (!rec || !key) return;
  if (obj_kind_of(rec) == TL_OBJ_RECORD) {
    TLRecord* r = (TLRecord*)rec;
    if (slot >= 0 && (size_t)slot < r->len) {
      TLRecordEntry* e = &r->entries[slot];
      if (e->key == key || (e->key && strcmp(e->key, key) == 0)) {
        e->val = val;
        return;
      }
    }
  }
  _tl_record_set(rec, key, val);
}

void _tl_record_copy(void* dst, void* src) {
  if (!dst || !src) return;
  if (obj_kind_of(src) != TL_OBJ_RECORD) return;
  TLRecord* s = (TLRecord*)src;
  for (size_t i = 0; i < s->len; i++) {
    _tl_record_set(dst, s->entries[i].key, s->entries[i].val);
  }
}

void* _tl_record_get(void* rec, const char* key) {
  if (!rec || !key) return NULL;
  TLObjKind k = obj_kind_of(rec);
  if (k == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)rec;
    if (strcmp(key, "length") == 0) {
      return _tl_box_double((double)a->len);
    }
    if (key[0] >= '0' && key[0] <= '9') {
      char* endp = NULL;
      unsigned long idx = strtoul(key, &endp, 10);
      if (endp && *endp == '\0' && idx < (unsigned long)a->len && a->data) {
        return a->data[idx];
      }
    }
    return NULL;
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)rec;
    if (strcmp(key, "length") == 0) {
      return _tl_box_double((double)a->len);
    }
    if (key[0] >= '0' && key[0] <= '9') {
      char* endp = NULL;
      unsigned long idx = strtoul(key, &endp, 10);
      if (endp && *endp == '\0' && idx < (unsigned long)a->len && a->data) {
        return _tl_box_double(a->data[idx]);
      }
    }
    return NULL;
  }
  if (k != TL_OBJ_RECORD) return NULL;
  TLRecord* r = (TLRecord*)rec;
  for (size_t i = 0; i < r->len; i++) {
    if (r->entries[i].key == key || strcmp(r->entries[i].key, key) == 0) {
      return r->entries[i].val;
    }
  }
  return NULL;
}

void* _tl_record_get_slot(void* rec, int32_t slot, const char* key) {
  if (!rec || !key) return NULL;
  if (obj_kind_of(rec) == TL_OBJ_RECORD) {
    TLRecord* r = (TLRecord*)rec;
    if (slot >= 0 && (size_t)slot < r->len) {
      TLRecordEntry* e = &r->entries[slot];
      if (e->key == key || (e->key && strcmp(e->key, key) == 0)) {
        return e->val;
      }
    }
  }
  return _tl_record_get(rec, key);
}

void _tl_array_register(void* arr) {
  if (!arr) return;
  TLArray* a = (TLArray*)arr;
  uint32_t init_cap = a->len > 0 ? (uint32_t)a->len : 1u;
  obj_register_with_cap(arr, TL_OBJ_ARRAY, false, init_cap);
}

static TLArray* array_alloc(size_t n) {
  bool in_frame = false;
  TLArray* a = (TLArray*)tl_alloc_zero(sizeof(TLArray), &in_frame);
  a->len = (int32_t)n;
  size_t cap = n > 0u ? n : 8u;
  a->data = (void**)calloc(cap, sizeof(void*));
  if (!a->data) {
    fprintf(stderr, "TypeLang runtime: out of memory allocating array\n");
    abort();
  }
  obj_register_with_cap(a, TL_OBJ_ARRAY, in_frame, (uint32_t)cap);
  return a;
}

static void array_append_in_place(TLArray* a, void* val) {
  if (!a) return;
  int32_t n = a->len > 0 ? a->len : 0;
  uint32_t cap = 0u;
  TLObjKind k = obj_lookup_info(a, NULL, &cap);
  if (k == TL_OBJ_NONE) return;
  if ((uint32_t)n >= cap || !a->data) {
    uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
    if (new_cap <= (uint32_t)n) new_cap = (uint32_t)n + 16u;
    void** nd = (void**)realloc(a->data, (size_t)new_cap * sizeof(void*));
    if (!nd) {
      fprintf(stderr, "TypeLang runtime: out of memory growing array\n");
      abort();
    }
    a->data = nd;
    obj_set_cap(a, new_cap);
  }
  a->data[n] = val;
  a->len = n + 1;
}

static TLNumArray* num_array_alloc(size_t n) {
  bool in_frame = false;
  TLNumArray* a = (TLNumArray*)tl_alloc_zero(sizeof(TLNumArray), &in_frame);
  a->len = (int32_t)n;
  size_t cap = n > 0u ? n : 16u;
  a->data = (double*)calloc(cap, sizeof(double));
  if (!a->data) {
    fprintf(stderr, "TypeLang runtime: out of memory allocating numeric array\n");
    abort();
  }
  obj_register_with_cap(a, TL_OBJ_NUM_ARRAY, in_frame, (uint32_t)cap);
  return a;
}

static void num_array_append_in_place(TLNumArray* a, double val) {
  if (!a) return;
  int32_t n = a->len > 0 ? a->len : 0;
  uint32_t cap = 0u;
  TLObjKind k = obj_lookup_info(a, NULL, &cap);
  if (k == TL_OBJ_NONE) return;
  if ((uint32_t)n >= cap || !a->data) {
    uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
    if (new_cap <= (uint32_t)n) new_cap = (uint32_t)n + 16u;
    double* nd = (double*)realloc(a->data, (size_t)new_cap * sizeof(double));
    if (!nd) {
      fprintf(stderr, "TypeLang runtime: out of memory growing numeric array\n");
      abort();
    }
    a->data = nd;
    obj_set_cap(a, new_cap);
  }
  a->data[n] = val;
  a->len = n + 1;
}

void* _tl_num_array_empty(void) {
  return num_array_alloc(0);
}

void* _tl_num_array_new(int32_t count, ...) {
  int32_t n = count > 0 ? count : 0;
  TLNumArray* a = num_array_alloc((size_t)n);
  va_list ap;
  va_start(ap, count);
  for (int32_t i = 0; i < n; i++) {
    a->data[i] = va_arg(ap, double);
  }
  va_end(ap);
  return a;
}

void* _tl_num_array_from(void* arr) {
  if (!arr) return num_array_alloc(0);
  TLObjKind k = obj_kind_of(arr);
  if (k == TL_OBJ_NUM_ARRAY) return arr;
  if (k == TL_OBJ_ARRAY) {
    TLArray* src = (TLArray*)arr;
    int32_t n = src->len > 0 ? src->len : 0;
    TLNumArray* out = num_array_alloc((size_t)n);
    for (int32_t i = 0; i < n; i++) {
      out->data[i] = _tl_unbox_double(src->data ? src->data[i] : NULL);
    }
    return out;
  }
  return num_array_alloc(0);
}

void _tl_num_array_register(void* arr) {
  if (!arr) return;
  TLNumArray* a = (TLNumArray*)arr;
  uint32_t init_cap = a->len > 0 ? (uint32_t)a->len : 1u;
  obj_register_with_cap(arr, TL_OBJ_NUM_ARRAY, false, init_cap);
}

void* _tl_num_array_push(void* arr, double val) {
  if (!arr) return NULL;
  uint32_t cap = 0u;
  TLObjKind k = obj_lookup_info(arr, NULL, &cap);
  if (k == TL_OBJ_NUM_ARRAY) {
    num_array_append_in_place((TLNumArray*)arr, val);
    return arr;
  }
  return _tl_array_push(arr, _tl_box_double(val));
}

double _tl_num_array_get(void* arr, double idx) {
  if (!arr) return 0.0;
  TLObjKind k = obj_kind_of(arr);
  if (k == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)arr;
    int64_t i = (int64_t)idx;
    if (i < 0 || a->len <= 0 || i >= (int64_t)a->len || !a->data) return 0.0;
    return a->data[i];
  }
  return _tl_unbox_double(_tl_index_get(arr, _tl_box_double(idx)));
}

void _tl_num_array_set(void* arr, double idx, double val) {
  if (!arr) return;
  TLObjKind k = obj_kind_of(arr);
  if (k == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)arr;
    int64_t i = (int64_t)idx;
    if (i < 0) return;
    if (a->len > 0 && i < (int64_t)a->len && a->data) {
      a->data[i] = val;
    } else if (i == (int64_t)(a->len > 0 ? a->len : 0)) {
      num_array_append_in_place(a, val);
    }
    return;
  }
  _tl_index_set(arr, _tl_box_double(idx), _tl_box_double(val));
}

void* _tl_array_push(void* arr, void* val) {
  if (!arr) return NULL;
  uint32_t cap = 0u;
  TLObjKind k = obj_lookup_info(arr, NULL, &cap);
  if (k == TL_OBJ_ARRAY) {
    array_append_in_place((TLArray*)arr, val);
    return arr;
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    return _tl_num_array_push(arr, _tl_unbox_double(val));
  }
  void* argv[1] = { val };
  return _tl_call_member_argv(arr, "push", 1, argv);
}

/* ============================================================================
 * 5. Closure Environments, Mutable Cells & Dynamic Dispatch
 * ============================================================================ */

void* _tl_env_alloc(int32_t count) {
  bool in_frame = false;
  TLEnv* env = (TLEnv*)tl_alloc_zero(sizeof(TLEnv), &in_frame);
  env->count = count;
  if (count > 0) {
    env->slots = (void**)tl_alloc_zero((size_t)count * sizeof(void*), NULL);
  }
  obj_register(env, TL_OBJ_ENV, in_frame);
  return env;
}

void _tl_env_set(void* env_ptr, int32_t idx, void* val) {
  if (!env_ptr) return;
  TLEnv* env = (TLEnv*)env_ptr;
  if (idx >= 0 && idx < env->count) {
    env->slots[idx] = val;
  }
}

void* _tl_env_get(void* env_ptr, int32_t idx) {
  if (!env_ptr) return NULL;
  TLEnv* env = (TLEnv*)env_ptr;
  if (idx >= 0 && idx < env->count) {
    return env->slots[idx];
  }
  return NULL;
}

void* _tl_cell_new(void* val) {
  bool in_frame = false;
  TLCell* c = (TLCell*)tl_alloc_zero(sizeof(TLCell), &in_frame);
  c->val = val;
  obj_register(c, TL_OBJ_CELL, in_frame);
  return c;
}

void* _tl_cell_get(void* cell) {
  if (!cell) return NULL;
  return ((TLCell*)cell)->val;
}

void _tl_cell_set(void* cell, void* val) {
  if (!cell) return;
  ((TLCell*)cell)->val = val;
}

void* _tl_make_closure(void* fn_ptr, void* env) {
  bool in_frame = false;
  TLClosure* c = (TLClosure*)tl_alloc_zero(sizeof(TLClosure), &in_frame);
  c->fn_ptr = fn_ptr;
  c->env = env;
  c->is_fn_ref = false;
  c->is_method = false;
  obj_register(c, TL_OBJ_CLOSURE, in_frame);
  return c;
}

void* _tl_make_fn_ref(void* fn_ptr) {
  bool in_frame = false;
  TLClosure* c = (TLClosure*)tl_alloc_zero(sizeof(TLClosure), &in_frame);
  c->fn_ptr = fn_ptr;
  c->env = NULL;
  c->is_fn_ref = true;
  c->is_method = false;
  obj_register(c, TL_OBJ_CLOSURE, in_frame);
  return c;
}

void* _tl_mark_method(void* clos) {
  if (!clos || obj_kind_of(clos) != TL_OBJ_CLOSURE) return clos;
  ((TLClosure*)clos)->is_method = true;
  return clos;
}

typedef void* (*TLFn0)(void);
typedef void* (*TLFn1)(void*);
typedef void* (*TLFn2)(void*, void*);
typedef void* (*TLFn3)(void*, void*, void*);
typedef void* (*TLFn4)(void*, void*, void*, void*);
typedef void* (*TLFn5)(void*, void*, void*, void*, void*);
typedef void* (*TLFn6)(void*, void*, void*, void*, void*, void*);
typedef void* (*TLFn7)(void*, void*, void*, void*, void*, void*, void*);
typedef void* (*TLFn8)(void*, void*, void*, void*, void*, void*, void*, void*);
typedef void* (*TLFn9)(void*, void*, void*, void*, void*, void*, void*, void*, void*);

static void* invoke_closure_vec(void* clos_ptr, int32_t argc, void** argv) {
  if (!clos_ptr || obj_kind_of(clos_ptr) != TL_OBJ_CLOSURE) return NULL;
  TLClosure* c = (TLClosure*)clos_ptr;
  if (!c->fn_ptr) return NULL;

  if (!c->is_fn_ref) {
    /* First argument is captured env pointer */
    switch (argc) {
      case 0: return ((TLFn1)c->fn_ptr)(c->env);
      case 1: return ((TLFn2)c->fn_ptr)(c->env, argv[0]);
      case 2: return ((TLFn3)c->fn_ptr)(c->env, argv[0], argv[1]);
      case 3: return ((TLFn4)c->fn_ptr)(c->env, argv[0], argv[1], argv[2]);
      case 4: return ((TLFn5)c->fn_ptr)(c->env, argv[0], argv[1], argv[2], argv[3]);
      case 5: return ((TLFn6)c->fn_ptr)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4]);
      case 6: return ((TLFn7)c->fn_ptr)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4], argv[5]);
      case 7: return ((TLFn8)c->fn_ptr)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6]);
      case 8: return ((TLFn9)c->fn_ptr)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], argv[7]);
      default: return NULL;
    }
  }

  switch (argc) {
    case 0: return ((TLFn0)c->fn_ptr)();
    case 1: return ((TLFn1)c->fn_ptr)(argv[0]);
    case 2: return ((TLFn2)c->fn_ptr)(argv[0], argv[1]);
    case 3: return ((TLFn3)c->fn_ptr)(argv[0], argv[1], argv[2]);
    case 4: return ((TLFn4)c->fn_ptr)(argv[0], argv[1], argv[2], argv[3]);
    case 5: return ((TLFn5)c->fn_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4]);
    case 6: return ((TLFn6)c->fn_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5]);
    case 7: return ((TLFn7)c->fn_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6]);
    case 8: return ((TLFn8)c->fn_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], argv[7]);
    default: return NULL;
  }
}

static void* call_closure_va(void* clos_ptr, int32_t argc, va_list ap) {
  void* argv[8];
  int32_t n = argc < 0 ? 0 : (argc > 8 ? 8 : argc);
  for (int32_t i = 0; i < n; i++) {
    argv[i] = va_arg(ap, void*);
  }
  return invoke_closure_vec(clos_ptr, n, argv);
}

void* _tl_call_closure_p(void* clos, ...) {
  va_list ap;
  va_start(ap, clos);
  int32_t argc = va_arg(ap, int32_t);
  void* res = call_closure_va(clos, argc, ap);
  va_end(ap);
  return res;
}

void* _tl_call_closure_d(void* clos, ...) {
  va_list ap;
  va_start(ap, clos);
  int32_t argc = va_arg(ap, int32_t);
  void* res = call_closure_va(clos, argc, ap);
  va_end(ap);
  return res;
}

void* _tl_call_closure_b(void* clos, ...) {
  va_list ap;
  va_start(ap, clos);
  int32_t argc = va_arg(ap, int32_t);
  void* res = call_closure_va(clos, argc, ap);
  va_end(ap);
  return res;
}

void* _tl_call_closure_argv(void* clos, int32_t argc, void** argv) {
  int32_t n = argc < 0 ? 0 : argc;
  return invoke_closure_vec(clos, n, argv);
}

static size_t array_len_u(void* arr);
static void* array_get_idx(void* arr, size_t idx);
static void array_set_idx(void* arr, size_t idx, void* val);

static void* call_member_vec(void* obj, const char* name, int32_t n, void** argv) {
  if (!name) return NULL;
  if (n < 0) n = 0;

  if (!obj) return NULL;
  TLObjKind ok = obj_kind_of(obj);

  /* Check record member closure first */
  if (ok == TL_OBJ_RECORD) {
    void* member = _tl_record_get(obj, name);
    if (member && obj_kind_of(member) == TL_OBJ_CLOSURE) {
      TLClosure* c = (TLClosure*)member;
      void* call_args[8];
      int32_t offset = 0;
      if (c->is_method) {
        call_args[0] = obj;
        offset = 1;
      }
      int32_t cn = n > (8 - offset) ? (8 - offset) : n;
      for (int32_t i = 0; i < cn; i++) {
        call_args[offset + i] = argv[i];
      }
      return invoke_closure_vec(member, offset + cn, call_args);
    }

    /* Built-in Array methods */
    if (strcmp(name, "push") == 0) {
      size_t cur_len = array_len_u(obj);
      array_set_idx(obj, cur_len, n > 0 ? argv[0] : NULL);
      _tl_record_set(obj, "length", _tl_box_double((double)(cur_len + 1u)));
      return obj;
    }
    if (strcmp(name, "pop") == 0) {
      return Array_pop(obj);
    }
    if (strcmp(name, "map") == 0) {
      return Array_map(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "filter") == 0) {
      return Array_filter(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "flatMap") == 0) {
      return flatMap(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "reduce") == 0) {
      return Array_reduce(obj, n > 0 ? argv[0] : NULL, n > 1 ? argv[1] : NULL);
    }
    if (strcmp(name, "slice") == 0) {
      double s = n > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double e = n > 1 ? _tl_unbox_double(argv[1]) : len(obj);
      return Array_slice(obj, s, e);
    }
    if (strcmp(name, "concat") == 0) {
      return Array_concat(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "join") == 0) {
      const char* delim = n > 0 ? _tl_any_to_string(argv[0]) : ",";
      return Array_join(obj, delim);
    }
    if (strcmp(name, "forEach") == 0 && n > 0 && argv[0]) {
      size_t alen = (size_t)len(obj);
      for (size_t i = 0; i < alen; i++) {
        char key[32];
        snprintf(key, sizeof(key), "%zu", i);
        void* item = _tl_record_get(obj, key);
        void* fargs[2] = { item, _tl_box_double((double)i) };
        invoke_closure_vec(argv[0], 1, fargs);
      }
      return NULL;
    }
    if (strcmp(name, "indexOf") == 0 && n > 0) {
      size_t alen = (size_t)len(obj);
      for (size_t i = 0; i < alen; i++) {
        char key[32];
        snprintf(key, sizeof(key), "%zu", i);
        if (_tl_eq_any(_tl_record_get(obj, key), argv[0])) {
          return _tl_box_double((double)i);
        }
      }
      return _tl_box_double(-1.0);
    }
    if ((strcmp(name, "includes") == 0 || strcmp(name, "contains") == 0) && n > 0) {
      size_t alen = (size_t)len(obj);
      for (size_t i = 0; i < alen; i++) {
        char key[32];
        snprintf(key, sizeof(key), "%zu", i);
        if (_tl_eq_any(_tl_record_get(obj, key), argv[0])) {
          return _tl_box_bool(true);
        }
      }
      return _tl_box_bool(false);
    }
    if (strcmp(name, "shift") == 0) {
      size_t alen = array_len_u(obj);
      if (alen == 0u) return NULL;
      void* first = array_get_idx(obj, 0u);
      for (size_t i = 1u; i < alen; i++) {
        array_set_idx(obj, i - 1u, array_get_idx(obj, i));
      }
      _tl_record_set(obj, "length", _tl_box_double((double)(alen - 1u)));
      return first;
    }
    if (strcmp(name, "splice") == 0) {
      int64_t alen = (int64_t)array_len_u(obj);
      int64_t st = n > 0 ? (int64_t)_tl_unbox_double(argv[0]) : 0;
      if (st < 0) st += alen;
      if (st < 0) st = 0;
      if (st > alen) st = alen;
      int64_t del = n > 1 ? (int64_t)_tl_unbox_double(argv[1]) : (alen - st);
      if (del < 0) del = 0;
      if (del > alen - st) del = alen - st;
      int64_t ins = n > 2 ? (int64_t)(n - 2) : 0;
      TLArray* removed = array_alloc((size_t)del);
      for (int64_t i = 0; i < del; i++) {
        removed->data[i] = array_get_idx(obj, (size_t)(st + i));
      }
      int64_t tail = alen - st - del;
      int64_t new_len = alen - del + ins;
      if (ins < del) {
        for (int64_t i = 0; i < tail; i++) {
          array_set_idx(obj, (size_t)(st + ins + i), array_get_idx(obj, (size_t)(st + del + i)));
        }
      } else if (ins > del) {
        for (int64_t i = tail - 1; i >= 0; i--) {
          array_set_idx(obj, (size_t)(st + ins + i), array_get_idx(obj, (size_t)(st + del + i)));
        }
      }
      for (int64_t i = 0; i < ins; i++) {
        array_set_idx(obj, (size_t)(st + i), argv[2 + i]);
      }
      _tl_record_set(obj, "length", _tl_box_double((double)new_len));
      return removed;
    }
    return NULL;
  }

  /* Built-in Array methods on TL_OBJ_NUM_ARRAY */
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)obj;
    if (strcmp(name, "push") == 0) {
      num_array_append_in_place(a, n > 0 ? _tl_unbox_double(argv[0]) : 0.0);
      return obj;
    }
    if (strcmp(name, "pop") == 0) return Array_pop(obj);
    if (strcmp(name, "map") == 0) return Array_map(obj, n > 0 ? argv[0] : NULL);
    if (strcmp(name, "filter") == 0) return Array_filter(obj, n > 0 ? argv[0] : NULL);
    if (strcmp(name, "flatMap") == 0) return flatMap(obj, n > 0 ? argv[0] : NULL);
    if (strcmp(name, "reduce") == 0) return Array_reduce(obj, n > 0 ? argv[0] : NULL, n > 1 ? argv[1] : NULL);
    if (strcmp(name, "slice") == 0) {
      double s = n > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double e = n > 1 ? _tl_unbox_double(argv[1]) : len(obj);
      return Array_slice(obj, s, e);
    }
    if (strcmp(name, "concat") == 0) return Array_concat(obj, n > 0 ? argv[0] : NULL);
    if (strcmp(name, "join") == 0) {
      const char* delim = n > 0 ? _tl_any_to_string(argv[0]) : ",";
      return Array_join(obj, delim);
    }
    if (strcmp(name, "forEach") == 0 && n > 0 && argv[0]) {
      size_t alen = array_len_u(obj);
      for (size_t i = 0; i < alen; i++) {
        void* item = _tl_box_double(a->data[i]);
        void* fargs[2] = { item, _tl_box_double((double)i) };
        invoke_closure_vec(argv[0], 1, fargs);
      }
      return NULL;
    }
    if (strcmp(name, "indexOf") == 0 && n > 0) {
      double target = _tl_unbox_double(argv[0]);
      size_t alen = array_len_u(obj);
      for (size_t i = 0; i < alen; i++) {
        if (a->data[i] == target) return _tl_box_double((double)i);
      }
      return _tl_box_double(-1.0);
    }
    if ((strcmp(name, "includes") == 0 || strcmp(name, "contains") == 0) && n > 0) {
      double target = _tl_unbox_double(argv[0]);
      size_t alen = array_len_u(obj);
      for (size_t i = 0; i < alen; i++) {
        if (a->data[i] == target) return _tl_box_bool(true);
      }
      return _tl_box_bool(false);
    }
    if (strcmp(name, "shift") == 0) {
      if (a->len <= 0 || !a->data) return NULL;
      double first = a->data[0];
      if (a->len > 1) {
        memmove(&a->data[0], &a->data[1], (size_t)(a->len - 1) * sizeof(double));
      }
      a->len--;
      return _tl_box_double(first);
    }
    if (strcmp(name, "unshift") == 0 && n > 0) {
      int32_t old_len = a->len > 0 ? a->len : 0;
      int32_t new_len = old_len + n;
      uint32_t cap = 0u;
      obj_lookup_info(a, NULL, &cap);
      if ((uint32_t)new_len > cap || !a->data) {
        uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
        while (new_cap < (uint32_t)new_len) new_cap *= 2u;
        double* nd = (double*)realloc(a->data, (size_t)new_cap * sizeof(double));
        if (!nd) abort();
        a->data = nd;
        obj_set_cap(a, new_cap);
      }
      if (old_len > 0) {
        memmove(&a->data[n], &a->data[0], (size_t)old_len * sizeof(double));
      }
      for (int32_t i = 0; i < n; i++) a->data[i] = _tl_unbox_double(argv[i]);
      a->len = new_len;
      return _tl_box_double((double)new_len);
    }
    if (strcmp(name, "splice") == 0) {
      int64_t alen = a->len > 0 ? (int64_t)a->len : 0;
      int64_t st = n > 0 ? (int64_t)_tl_unbox_double(argv[0]) : 0;
      if (st < 0) st += alen;
      if (st < 0) st = 0;
      if (st > alen) st = alen;
      int64_t del = n > 1 ? (int64_t)_tl_unbox_double(argv[1]) : (alen - st);
      if (del < 0) del = 0;
      if (del > alen - st) del = alen - st;
      int64_t ins = n > 2 ? (int64_t)(n - 2) : 0;
      TLNumArray* removed = num_array_alloc((size_t)del);
      for (int64_t i = 0; i < del; i++) {
        removed->data[i] = a->data[st + i];
      }
      int64_t new_len = alen - del + ins;
      uint32_t cap = 0u;
      obj_lookup_info(a, NULL, &cap);
      if ((uint32_t)new_len > cap || !a->data) {
        uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
        while (new_cap < (uint32_t)new_len) new_cap *= 2u;
        double* nd = (double*)realloc(a->data, (size_t)new_cap * sizeof(double));
        if (!nd) abort();
        a->data = nd;
        obj_set_cap(a, new_cap);
      }
      int64_t tail = alen - st - del;
      if (tail > 0) {
        memmove(&a->data[st + ins], &a->data[st + del], (size_t)tail * sizeof(double));
      }
      for (int64_t i = 0; i < ins; i++) {
        a->data[st + i] = _tl_unbox_double(argv[2 + i]);
      }
      a->len = (int32_t)new_len;
      return removed;
    }
    return NULL;
  }

  /* Built-in Array methods on TL_OBJ_ARRAY (%struct.Array) */
  if (ok == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)obj;
    if (strcmp(name, "push") == 0) {
      array_append_in_place(a, n > 0 ? argv[0] : NULL);
      return obj;
    }
    if (strcmp(name, "pop") == 0) {
      return Array_pop(obj);
    }
    if (strcmp(name, "map") == 0) {
      return Array_map(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "filter") == 0) {
      return Array_filter(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "flatMap") == 0) {
      return flatMap(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "reduce") == 0) {
      return Array_reduce(obj, n > 0 ? argv[0] : NULL, n > 1 ? argv[1] : NULL);
    }
    if (strcmp(name, "slice") == 0) {
      double s = n > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double e = n > 1 ? _tl_unbox_double(argv[1]) : len(obj);
      return Array_slice(obj, s, e);
    }
    if (strcmp(name, "concat") == 0) {
      return Array_concat(obj, n > 0 ? argv[0] : NULL);
    }
    if (strcmp(name, "join") == 0) {
      const char* delim = n > 0 ? _tl_any_to_string(argv[0]) : ",";
      return Array_join(obj, delim);
    }
    if (strcmp(name, "forEach") == 0 && n > 0 && argv[0]) {
      size_t alen = array_len_u(obj);
      for (size_t i = 0; i < alen; i++) {
        void* item = a->data[i];
        void* fargs[2] = { item, _tl_box_double((double)i) };
        invoke_closure_vec(argv[0], 1, fargs);
      }
      return NULL;
    }
    if (strcmp(name, "indexOf") == 0 && n > 0) {
      size_t alen = array_len_u(obj);
      for (size_t i = 0; i < alen; i++) {
        if (_tl_eq_any(a->data[i], argv[0])) {
          return _tl_box_double((double)i);
        }
      }
      return _tl_box_double(-1.0);
    }
    if ((strcmp(name, "includes") == 0 || strcmp(name, "contains") == 0) && n > 0) {
      size_t alen = array_len_u(obj);
      for (size_t i = 0; i < alen; i++) {
        if (_tl_eq_any(a->data[i], argv[0])) {
          return _tl_box_bool(true);
        }
      }
      return _tl_box_bool(false);
    }
    if (strcmp(name, "shift") == 0) {
      if (a->len <= 0 || !a->data) return NULL;
      void* first = a->data[0];
      if (a->len > 1) {
        memmove(&a->data[0], &a->data[1], (size_t)(a->len - 1) * sizeof(void*));
      }
      a->len--;
      return first;
    }
    if (strcmp(name, "unshift") == 0 && n > 0) {
      int32_t old_len = a->len > 0 ? a->len : 0;
      int32_t new_len = old_len + n;
      uint32_t cap = 0u;
      obj_lookup_info(a, NULL, &cap);
      if ((uint32_t)new_len > cap || !a->data) {
        uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
        while (new_cap < (uint32_t)new_len) new_cap *= 2u;
        void** nd = (void**)realloc(a->data, (size_t)new_cap * sizeof(void*));
        if (!nd) abort();
        a->data = nd;
        obj_set_cap(a, new_cap);
      }
      if (old_len > 0) {
        memmove(&a->data[n], &a->data[0], (size_t)old_len * sizeof(void*));
      }
      for (int32_t i = 0; i < n; i++) a->data[i] = argv[i];
      a->len = new_len;
      return _tl_box_double((double)new_len);
    }
    if (strcmp(name, "splice") == 0) {
      int64_t alen = a->len > 0 ? (int64_t)a->len : 0;
      int64_t st = n > 0 ? (int64_t)_tl_unbox_double(argv[0]) : 0;
      if (st < 0) st += alen;
      if (st < 0) st = 0;
      if (st > alen) st = alen;
      int64_t del = n > 1 ? (int64_t)_tl_unbox_double(argv[1]) : (alen - st);
      if (del < 0) del = 0;
      if (del > alen - st) del = alen - st;
      int64_t ins = n > 2 ? (int64_t)(n - 2) : 0;
      TLArray* removed = array_alloc((size_t)del);
      for (int64_t i = 0; i < del; i++) {
        removed->data[i] = a->data[st + i];
      }
      int64_t new_len = alen - del + ins;
      uint32_t cap = 0u;
      obj_lookup_info(a, NULL, &cap);
      if ((uint32_t)new_len > cap || !a->data) {
        uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
        while (new_cap < (uint32_t)new_len) new_cap *= 2u;
        void** nd = (void**)realloc(a->data, (size_t)new_cap * sizeof(void*));
        if (!nd) abort();
        a->data = nd;
        obj_set_cap(a, new_cap);
      }
      int64_t tail = alen - st - del;
      if (tail > 0) {
        memmove(&a->data[st + ins], &a->data[st + del], (size_t)tail * sizeof(void*));
      }
      for (int64_t i = 0; i < ins; i++) {
        a->data[st + i] = argv[2 + i];
      }
      a->len = (int32_t)new_len;
      return removed;
    }
    return NULL;
  }

  /* Built-in String methods */
  if (ok == TL_OBJ_NONE) {
    const char* s = (const char*)obj;
    if (strcmp(name, "trim") == 0) return String_trim(s);
    if (strcmp(name, "toUpperCase") == 0 || strcmp(name, "toUpper") == 0) return String_toUpperCase(s);
    if (strcmp(name, "toLowerCase") == 0 || strcmp(name, "toLower") == 0) return String_toLowerCase(s);
    if (strcmp(name, "split") == 0) return String_split(s, n > 0 ? _tl_any_to_string(argv[0]) : "");
    if (strcmp(name, "slice") == 0) {
      double st = n > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double en = n > 1 ? _tl_unbox_double(argv[1]) : (double)strlen(s);
      return String_slice(s, st, en);
    }
    if (strcmp(name, "substring") == 0) {
      double st = n > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double en = n > 1 ? _tl_unbox_double(argv[1]) : (double)strlen(s);
      return String_substring(s, st, en);
    }
    if (strcmp(name, "contains") == 0 || strcmp(name, "includes") == 0) {
      return _tl_box_bool(String_contains(s, n > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "startsWith") == 0) {
      return _tl_box_bool(String_startsWith(s, n > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "endsWith") == 0) {
      return _tl_box_bool(String_endsWith(s, n > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "indexOf") == 0) {
      return _tl_box_double(String_indexOf(s, n > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "replace") == 0) {
      return String_replace(
        s,
        n > 0 ? _tl_any_to_string(argv[0]) : "",
        n > 1 ? _tl_any_to_string(argv[1]) : ""
      );
    }
    if (strcmp(name, "charAt") == 0) {
      double idx = n > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      return String_slice(s, idx, idx + 1.0);
    }
    if (strcmp(name, "concat") == 0) {
      return concat(s, n > 0 ? _tl_any_to_string(argv[0]) : "");
    }
    if (strcmp(name, "length") == 0 || strcmp(name, "len") == 0) {
      return _tl_box_double((double)strlen(s));
    }
  }

  return NULL;
}

/* ============================================================================
 * 6. Ranges, Collections & Stdlib Helpers
 * ============================================================================ */

void* _tl_range(double start, double end, bool inclusive) {
  int64_t count = 0;
  double cur = start;
  while (inclusive ? (cur <= end) : (cur < end)) {
    count++;
    cur += 1.0;
    if (count > 10000000) break;
  }
  TLArray* arr = array_alloc((size_t)count);
  cur = start;
  for (int64_t i = 0; i < count; i++) {
    arr->data[i] = _tl_box_double(cur);
    cur += 1.0;
  }
  return arr;
}

void* map(void* a0, void* a1) {
  bool first_is_fn = a0 && obj_kind_of(a0) == TL_OBJ_CLOSURE;
  void* fn = first_is_fn ? a0 : a1;
  void* collection = first_is_fn ? a1 : a0;
  size_t n = array_len_u(collection);
  if (!collection || !fn || n == 0u) return array_alloc(0);
  TLArray* out = array_alloc(n);
  for (size_t i = 0; i < n; i++) {
    void* item = array_get_idx(collection, i);
    void* args[1] = { item };
    out->data[i] = invoke_closure_vec(fn, 1, args);
  }
  return out;
}

void* filter(void* a0, void* a1) {
  bool first_is_fn = a0 && obj_kind_of(a0) == TL_OBJ_CLOSURE;
  void* fn = first_is_fn ? a0 : a1;
  void* collection = first_is_fn ? a1 : a0;
  size_t n = array_len_u(collection);
  if (!collection || !fn || n == 0u) return array_alloc(0);
  void** tmp = (void**)malloc(n * sizeof(void*));
  if (!tmp) abort();
  size_t out_i = 0;
  for (size_t i = 0; i < n; i++) {
    void* item = array_get_idx(collection, i);
    void* args[1] = { item };
    if (_tl_unbox_bool(invoke_closure_vec(fn, 1, args))) {
      tmp[out_i++] = item;
    }
  }
  TLArray* out = array_alloc(out_i);
  if (out_i > 0) memcpy(out->data, tmp, out_i * sizeof(void*));
  free(tmp);
  return out;
}

void* flatMap(void* a0, void* a1) {
  bool first_is_fn = a0 && obj_kind_of(a0) == TL_OBJ_CLOSURE;
  void* fn = first_is_fn ? a0 : a1;
  void* collection = first_is_fn ? a1 : a0;
  size_t n = array_len_u(collection);
  if (!collection || !fn || n == 0u) return array_alloc(0);
  TLArray* out = array_alloc(0);
  for (size_t i = 0; i < n; i++) {
    void* item = array_get_idx(collection, i);
    void* args[1] = { item };
    void* mapped = invoke_closure_vec(fn, 1, args);
    size_t mlen = array_len_u(mapped);
    for (size_t j = 0; j < mlen; j++) {
      array_append_in_place(out, array_get_idx(mapped, j));
    }
  }
  return out;
}

char* concat(const char* a, const char* b) {
  if (!a) a = "";
  if (!b) b = "";
  size_t la = strlen(a);
  size_t lb = strlen(b);
  char* out = (char*)tl_alloc_zero(la + lb + 1u, NULL);
  memcpy(out, a, la);
  memcpy(out + la, b, lb + 1u);
  return out;
}

double len(void* p) {
  if (!p) return 0.0;
  TLObjKind k = obj_kind_of(p);
  if (k == TL_OBJ_ARRAY) {
    return (double)(((TLArray*)p)->len > 0 ? ((TLArray*)p)->len : 0);
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    return (double)(((TLNumArray*)p)->len > 0 ? ((TLNumArray*)p)->len : 0);
  }
  if (k == TL_OBJ_MAP) {
    return Map_size(p);
  }
  if (k == TL_OBJ_SET) {
    return Set_size(p);
  }
  if (k == TL_OBJ_RECORD) {
    void* l = _tl_record_get(p, "length");
    if (l) return _tl_unbox_double(l);
    return (double)((TLRecord*)p)->len;
  }
  if (k == TL_OBJ_NONE) {
    return (double)strlen((const char*)p);
  }
  return 0.0;
}

static size_t array_len_u(void* arr) {
  if (!arr) return 0u;
  TLObjKind ok = obj_kind_of(arr);
  if (ok == TL_OBJ_ARRAY) {
    int32_t n = ((TLArray*)arr)->len;
    return n > 0 ? (size_t)n : 0u;
  }
  if (ok == TL_OBJ_NUM_ARRAY) {
    int32_t n = ((TLNumArray*)arr)->len;
    return n > 0 ? (size_t)n : 0u;
  }
  if (ok == TL_OBJ_RECORD) {
    void* l = _tl_record_get(arr, "length");
    if (!l) return 0u;
    double d = _tl_unbox_double(l);
    return d > 0.0 ? (size_t)d : 0u;
  }
  return 0u;
}

static int64_t clamp_slice_index(double raw, int64_t n) {
  int64_t idx = (int64_t)raw;
  if (idx < 0) idx = n + idx;
  if (idx < 0) idx = 0;
  if (idx > n) idx = n;
  return idx;
}

static void* array_get_idx(void* arr, size_t idx) {
  if (!arr) return NULL;
  TLObjKind ok = obj_kind_of(arr);
  if (ok == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)arr;
    if (idx >= (size_t)(a->len > 0 ? a->len : 0) || !a->data) return NULL;
    return a->data[idx];
  }
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)arr;
    if (idx >= (size_t)(a->len > 0 ? a->len : 0) || !a->data) return NULL;
    return _tl_box_double(a->data[idx]);
  }
  if (ok == TL_OBJ_RECORD) {
    char key[32];
    snprintf(key, sizeof(key), "%zu", idx);
    return _tl_record_get(arr, key);
  }
  return NULL;
}

static void array_set_idx(void* arr, size_t idx, void* val) {
  if (!arr) return;
  TLObjKind ok = obj_kind_of(arr);
  if (ok == TL_OBJ_RECORD) {
    char key[32];
    snprintf(key, sizeof(key), "%zu", idx);
    _tl_record_set(arr, key, val);
    return;
  }
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)arr;
    double dv = _tl_unbox_double(val);
    if (idx < (size_t)(a->len > 0 ? a->len : 0) && a->data) {
      a->data[idx] = dv;
      return;
    }
    if (idx == (size_t)(a->len > 0 ? a->len : 0)) {
      num_array_append_in_place(a, dv);
    }
    return;
  }
  if (ok != TL_OBJ_ARRAY) return;
  TLArray* a = (TLArray*)arr;
  if (idx < (size_t)(a->len > 0 ? a->len : 0) && a->data) {
    a->data[idx] = val;
    return;
  }
  if (idx == (size_t)(a->len > 0 ? a->len : 0)) {
    array_append_in_place(a, val);
  }
}

void* Array_map(void* arr, void* fn) {
  return map(arr, fn);
}

void* Array_filter(void* arr, void* fn) {
  return filter(arr, fn);
}

void* Array_reduce(void* arr, void* a1, void* a2) {
  bool first_is_fn = a1 && obj_kind_of(a1) == TL_OBJ_CLOSURE;
  void* fn = first_is_fn ? a1 : a2;
  void* acc = first_is_fn ? a2 : a1;
  TLObjKind ok = arr ? obj_kind_of(arr) : TL_OBJ_NONE;
  if (!arr || !fn || (ok != TL_OBJ_ARRAY && ok != TL_OBJ_NUM_ARRAY && ok != TL_OBJ_RECORD)) return acc;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    void* args[2] = { acc, array_get_idx(arr, i) };
    acc = invoke_closure_vec(fn, 2, args);
  }
  return acc;
}

void* Array_push(void* arr, void* val) {
  size_t n = array_len_u(arr);
  TLArray* out = array_alloc(n + 1u);
  for (size_t i = 0; i < n; i++) {
    out->data[i] = array_get_idx(arr, i);
  }
  out->data[n] = val;
  return out;
}

void* Array_pop(void* arr) {
  if (!arr) return NULL;
  TLObjKind ok = obj_kind_of(arr);
  if (ok == TL_OBJ_RECORD) {
    size_t n = array_len_u(arr);
    if (n == 0u) return NULL;
    char key[32];
    snprintf(key, sizeof(key), "%zu", n - 1u);
    void* val = _tl_record_get(arr, key);
    _tl_record_set(arr, "length", _tl_box_double((double)(n - 1u)));
    return val;
  }
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)arr;
    if (a->len <= 0 || !a->data) return NULL;
    a->len--;
    return _tl_box_double(a->data[a->len]);
  }
  if (ok != TL_OBJ_ARRAY) return NULL;
  TLArray* a = (TLArray*)arr;
  if (a->len <= 0 || !a->data) return NULL;
  a->len--;
  return a->data[a->len];
}

void* Array_slice(void* arr, double start, double end) {
  if (!arr) return array_alloc(0);
  TLObjKind ok = obj_kind_of(arr);
  if (ok == TL_OBJ_NONE) {
    return String_slice((const char*)arr, start, end);
  }
  if (ok != TL_OBJ_ARRAY && ok != TL_OBJ_NUM_ARRAY && ok != TL_OBJ_RECORD) return array_alloc(0);
  int64_t n = (int64_t)array_len_u(arr);
  int64_t s = clamp_slice_index(start, n);
  int64_t e = clamp_slice_index(end, n);
  if (e <= s) return ok == TL_OBJ_NUM_ARRAY ? (void*)num_array_alloc(0) : (void*)array_alloc(0);
  size_t cnt = (size_t)(e - s);
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* src = (TLNumArray*)arr;
    TLNumArray* out = num_array_alloc(cnt);
    for (size_t i = 0; i < cnt; i++) {
      out->data[i] = src->data[(size_t)s + i];
    }
    return out;
  }
  TLArray* out = array_alloc(cnt);
  for (size_t i = 0; i < cnt; i++) {
    out->data[i] = array_get_idx(arr, (size_t)s + i);
  }
  return out;
}

void* Array_concat(void* a, void* b) {
  size_t na = array_len_u(a);
  size_t nb = array_len_u(b);
  TLObjKind ka = a ? obj_kind_of(a) : TL_OBJ_NONE;
  TLObjKind kb = b ? obj_kind_of(b) : TL_OBJ_NONE;
  if (ka == TL_OBJ_NUM_ARRAY && kb == TL_OBJ_NUM_ARRAY) {
    TLNumArray* naa = (TLNumArray*)a;
    TLNumArray* nab = (TLNumArray*)b;
    TLNumArray* out = num_array_alloc(na + nb);
    if (na > 0) memcpy(out->data, naa->data, na * sizeof(double));
    if (nb > 0) memcpy(out->data + na, nab->data, nb * sizeof(double));
    return out;
  }
  TLArray* out = array_alloc(na + nb);
  for (size_t i = 0; i < na; i++) {
    out->data[i] = array_get_idx(a, i);
  }
  for (size_t j = 0; j < nb; j++) {
    out->data[na + j] = array_get_idx(b, j);
  }
  return out;
}

char* Array_join(void* arr, const char* delim) {
  if (!delim) delim = "";
  TLObjKind ok = arr ? obj_kind_of(arr) : TL_OBJ_NONE;
  if (!arr || (ok != TL_OBJ_ARRAY && ok != TL_OBJ_NUM_ARRAY && ok != TL_OBJ_RECORD)) return tl_strdup_scoped("");
  size_t n = array_len_u(arr);
  if (n == 0u) return tl_strdup_scoped("");
  size_t dlen = strlen(delim);
  size_t total = 0u;
  char** parts = (char**)tl_alloc_zero(n * sizeof(char*), NULL);
  size_t* lens = (size_t*)tl_alloc_zero(n * sizeof(size_t), NULL);
  for (size_t i = 0; i < n; i++) {
    parts[i] = _tl_any_to_string(array_get_idx(arr, i));
    lens[i] = strlen(parts[i]);
    total += lens[i] + (i > 0u ? dlen : 0u);
  }
  char* out = (char*)tl_alloc_zero(total + 1u, NULL);
  size_t pos = 0u;
  for (size_t i = 0; i < n; i++) {
    if (i > 0u && dlen > 0u) {
      memcpy(out + pos, delim, dlen);
      pos += dlen;
    }
    if (lens[i] > 0u) {
      memcpy(out + pos, parts[i], lens[i]);
      pos += lens[i];
    }
  }
  out[pos] = '\0';
  return out;
}

char* String_concat(const char* a, const char* b) {
  return concat(a, b);
}

char* String_trim(const char* s) {
  if (!s) return tl_strdup_scoped("");
  const char* start = s;
  while (*start && isspace((unsigned char)*start)) start++;
  const char* end = start + strlen(start);
  while (end > start && isspace((unsigned char)end[-1])) end--;
  size_t n = (size_t)(end - start);
  char* out = (char*)tl_alloc_zero(n + 1u, NULL);
  if (n > 0u) memcpy(out, start, n);
  out[n] = '\0';
  return out;
}

char* String_toUpperCase(const char* s) {
  if (!s) return tl_strdup_scoped("");
  size_t n = strlen(s);
  char* out = (char*)tl_alloc_zero(n + 1u, NULL);
  for (size_t i = 0; i < n; i++) {
    out[i] = (char)toupper((unsigned char)s[i]);
  }
  out[n] = '\0';
  return out;
}

char* String_toLowerCase(const char* s) {
  if (!s) return tl_strdup_scoped("");
  size_t n = strlen(s);
  char* out = (char*)tl_alloc_zero(n + 1u, NULL);
  for (size_t i = 0; i < n; i++) {
    out[i] = (char)tolower((unsigned char)s[i]);
  }
  out[n] = '\0';
  return out;
}

void* String_split(const char* s, const char* delim) {
  if (!s) s = "";
  if (!delim) delim = "";
  TLArray* out = array_alloc(0);
  size_t s_len = strlen(s);
  size_t d_len = strlen(delim);
  if (d_len == 0u) {
    for (size_t i = 0; i < s_len; i++) {
      char* ch = (char*)tl_alloc_zero(2u, NULL);
      ch[0] = s[i];
      ch[1] = '\0';
      array_append_in_place(out, ch);
    }
    return out;
  }
  const char* cur = s;
  for (;;) {
    const char* hit = strstr(cur, delim);
    if (!hit) {
      array_append_in_place(out, tl_strdup_scoped(cur));
      break;
    }
    size_t part_len = (size_t)(hit - cur);
    char* part = (char*)tl_alloc_zero(part_len + 1u, NULL);
    if (part_len > 0u) memcpy(part, cur, part_len);
    part[part_len] = '\0';
    array_append_in_place(out, part);
    cur = hit + d_len;
  }
  return out;
}

char* String_slice(const char* s, double start, double end) {
  if (!s) return tl_strdup_scoped("");
  int64_t n = (int64_t)strlen(s);
  int64_t st = clamp_slice_index(start, n);
  int64_t en = clamp_slice_index(end, n);
  if (en <= st) return tl_strdup_scoped("");
  size_t len_out = (size_t)(en - st);
  char* out = (char*)tl_alloc_zero(len_out + 1u, NULL);
  memcpy(out, s + st, len_out);
  out[len_out] = '\0';
  return out;
}

char* String_substring(const char* s, double start, double end) {
  if (!s) return tl_strdup_scoped("");
  int64_t n = (int64_t)strlen(s);
  int64_t st = (int64_t)start;
  int64_t en = (int64_t)end;
  if (st < 0) st = 0;
  if (st > n) st = n;
  if (en < 0) en = 0;
  if (en > n) en = n;
  if (st > en) {
    int64_t tmp = st;
    st = en;
    en = tmp;
  }
  size_t len_out = (size_t)(en - st);
  char* out = (char*)tl_alloc_zero(len_out + 1u, NULL);
  if (len_out > 0u) memcpy(out, s + st, len_out);
  out[len_out] = '\0';
  return out;
}

bool String_contains(const char* s, const char* needle) {
  if (!s || !needle) return false;
  return strstr(s, needle) != NULL;
}

bool String_startsWith(const char* s, const char* prefix) {
  if (!s || !prefix) return false;
  size_t plen = strlen(prefix);
  return strncmp(s, prefix, plen) == 0;
}

bool String_endsWith(const char* s, const char* suffix) {
  if (!s || !suffix) return false;
  size_t slen = strlen(s);
  size_t xlen = strlen(suffix);
  if (xlen > slen) return false;
  return memcmp(s + (slen - xlen), suffix, xlen) == 0;
}

double String_indexOf(const char* s, const char* needle) {
  if (!s || !needle) return -1.0;
  const char* hit = strstr(s, needle);
  return hit ? (double)(hit - s) : -1.0;
}

char* String_replace(const char* s, const char* search, const char* replacement) {
  if (!s) return tl_strdup_scoped("");
  if (!search) search = "";
  if (!replacement) replacement = "";
  size_t slen = strlen(s);
  size_t qlen = strlen(search);
  size_t rlen = strlen(replacement);
  if (qlen == 0u) {
    return concat(replacement, s);
  }
  const char* hit = strstr(s, search);
  if (!hit) return tl_strdup_scoped(s);
  size_t prefix_len = (size_t)(hit - s);
  size_t suffix_len = slen - prefix_len - qlen;
  char* out = (char*)tl_alloc_zero(prefix_len + rlen + suffix_len + 1u, NULL);
  if (prefix_len > 0u) memcpy(out, s, prefix_len);
  if (rlen > 0u) memcpy(out + prefix_len, replacement, rlen);
  if (suffix_len > 0u) memcpy(out + prefix_len + rlen, hit + qlen, suffix_len);
  out[prefix_len + rlen + suffix_len] = '\0';
  return out;
}

double parse_int(const char* s) {
  if (!s) return 0.0;
  return (double)strtoll(s, NULL, 10);
}

double parse_float(const char* s) {
  if (!s) return 0.0;
  return strtod(s, NULL);
}

double time_now(void) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

double Math_min(double a, double b) { return a < b ? a : b; }
double Math_max(double a, double b) { return a > b ? a : b; }
double Math_atan2(double a, double b) { return atan2(a, b); }
double Math_log(double a) { return log(a); }
double Math_sqrt(double a) { return sqrt(a); }
double Math_pow(double a, double b) { return pow(a, b); }
double Math_abs(double a) { return fabs(a); }
double Math_floor(double a) { return floor(a); }
double Math_ceil(double a) { return ceil(a); }
double Math_sin(double a) { return sin(a); }
double Math_cos(double a) { return cos(a); }
double Math_tan(double a) { return tan(a); }
double Math_asin(double a) { return asin(a); }
double Math_acos(double a) { return acos(a); }
double Math_atan(double a) { return atan(a); }
double Math_hypot(double a, double b) { return hypot(a, b); }
double Math_clamp(double x, double lo, double hi) { return x < lo ? lo : (x > hi ? hi : x); }
double Math_lerp(double a, double b, double t) { return a + (b - a) * t; }
double Math_sign(double a) { return (a > 0.0) - (a < 0.0); }
double Math_trunc(double a) { return trunc(a); }
double Math_fract(double a) { return a - floor(a); }
double Math_degToRad(double a) { return a * (3.14159265358979323846 / 180.0); }
double Math_radToDeg(double a) { return a * (180.0 / 3.14159265358979323846); }
double Math_round(double a) { return round(a); }

double Math_bitwise_and(double a, double b) {
  return (double)((int32_t)a & (int32_t)b);
}
double Math_bitwise_or(double a, double b) {
  return (double)((int32_t)a | (int32_t)b);
}
double Math_bitwise_xor(double a, double b) {
  return (double)((int32_t)a ^ (int32_t)b);
}
double Math_bitwise_not(double a) {
  return (double)(~(int32_t)a);
}
double Math_bitwise_shl(double a, double b) {
  uint32_t shift = ((uint32_t)(int32_t)b) & 31u;
  return (double)(int32_t)(((uint32_t)(int32_t)a) << shift);
}
double Math_bitwise_shr(double a, double b) {
  uint32_t shift = ((uint32_t)(int32_t)b) & 31u;
  return (double)((int32_t)a >> shift);
}

double Math_random(void) {
  if (!tls_state.rng_seeded) {
    tls_state.rng_seeded = 1;
    uint32_t seed = (uint32_t)time(NULL) ^ (uint32_t)(uintptr_t)&tls_state;
    if (seed == 0u) seed = 0x12345678u;
    tls_state.rng_state = seed;
  }
  uint32_t x = tls_state.rng_state;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  tls_state.rng_state = x;
  return (double)(x & 0x00ffffffu) / (double)0x01000000u;
}

/* ============================================================================
 * 7. Core-to-C11 Backend Helpers (ADTs, arrays, indexing, print, dynamic ops)
 * ============================================================================ */

void* _tl_adt_new(int32_t tag, int32_t arity, ...) {
  bool in_frame = false;
  TLAdt* adt = (TLAdt*)tl_alloc_zero(sizeof(TLAdt), &in_frame);
  adt->tag = tag;
  adt->ctor_name = NULL;
  adt->arity = arity > 0 ? arity : 0;
  if (adt->arity > 0) {
    adt->fields = (void**)tl_alloc_zero((size_t)adt->arity * sizeof(void*), NULL);
    va_list ap;
    va_start(ap, arity);
    for (int32_t i = 0; i < adt->arity; i++) {
      adt->fields[i] = va_arg(ap, void*);
    }
    va_end(ap);
  }
  obj_register(adt, TL_OBJ_ADT, in_frame);
  return adt;
}

void* _tl_adt_new_named(int32_t tag, const char* ctor_name, int32_t arity, ...) {
  bool in_frame = false;
  TLAdt* adt = (TLAdt*)tl_alloc_zero(sizeof(TLAdt), &in_frame);
  adt->tag = tag;
  adt->ctor_name = ctor_name;
  adt->arity = arity > 0 ? arity : 0;
  if (adt->arity > 0) {
    adt->fields = (void**)tl_alloc_zero((size_t)adt->arity * sizeof(void*), NULL);
    va_list ap;
    va_start(ap, arity);
    for (int32_t i = 0; i < adt->arity; i++) {
      adt->fields[i] = va_arg(ap, void*);
    }
    va_end(ap);
  }
  obj_register(adt, TL_OBJ_ADT, in_frame);
  return adt;
}

static bool adt_is(void* p, const char* ctor_name) {
  if (!p || obj_kind_of(p) != TL_OBJ_ADT) return false;
  TLAdt* adt = (TLAdt*)p;
  if (!adt->ctor_name || !ctor_name) return false;
  return strcmp(adt->ctor_name, ctor_name) == 0;
}

int32_t _tl_adt_tag(void* p) {
  if (!p || obj_kind_of(p) != TL_OBJ_ADT) return -1;
  return ((TLAdt*)p)->tag;
}

void* _tl_adt_field(void* p, int32_t idx) {
  if (!p || obj_kind_of(p) != TL_OBJ_ADT) return NULL;
  TLAdt* adt = (TLAdt*)p;
  if (idx < 0 || idx >= adt->arity) return NULL;
  return adt->fields[idx];
}

void* _tl_array_new(int32_t count, ...) {
  int32_t n = count > 0 ? count : 0;
  TLArray* arr = array_alloc((size_t)n);
  va_list ap;
  va_start(ap, count);
  for (int32_t i = 0; i < n; i++) {
    arr->data[i] = va_arg(ap, void*);
  }
  va_end(ap);
  return arr;
}

void* _tl_index_get(void* target, void* idx) {
  if (!target) return NULL;
  TLObjKind tk = obj_kind_of(target);
  if (tk == TL_OBJ_NONE) {
    const char* s = (const char*)target;
    int64_t i = (int64_t)_tl_unbox_double(idx);
    int64_t n = (int64_t)strlen(s);
    if (i < 0 || i >= n) return tl_strdup_scoped("");
    char* ch = (char*)tl_alloc_zero(2u, NULL);
    ch[0] = s[i];
    ch[1] = '\0';
    return ch;
  }
  if (tk == TL_OBJ_ARRAY || tk == TL_OBJ_NUM_ARRAY) {
    int64_t i = (int64_t)_tl_unbox_double(idx);
    if (i < 0) return NULL;
    return array_get_idx(target, (size_t)i);
  }
  if (tk == TL_OBJ_RECORD) {
    TLObjKind ik = idx ? obj_kind_of(idx) : TL_OBJ_NONE;
    if (idx && ik == TL_OBJ_NONE) {
      return _tl_record_get(target, (const char*)idx);
    }
    int64_t i = (int64_t)_tl_unbox_double(idx);
    char key[32];
    snprintf(key, sizeof(key), "%lld", (long long)i);
    return _tl_record_get(target, key);
  }
  if (tk == TL_OBJ_ADT) {
    int32_t i = (int32_t)_tl_unbox_double(idx);
    return _tl_adt_field(target, i);
  }
  return NULL;
}

void _tl_index_set(void* target, void* idx, void* val) {
  if (!target) return;
  TLObjKind tk = obj_kind_of(target);
  if (tk == TL_OBJ_ARRAY || tk == TL_OBJ_NUM_ARRAY) {
    int64_t i = (int64_t)_tl_unbox_double(idx);
    if (i >= 0) array_set_idx(target, (size_t)i, val);
    return;
  }
  if (tk != TL_OBJ_RECORD) return;
  TLObjKind ik = idx ? obj_kind_of(idx) : TL_OBJ_NONE;
  if (idx && ik == TL_OBJ_NONE) {
    _tl_record_set(target, (const char*)idx, val);
    return;
  }
  int64_t i = (int64_t)_tl_unbox_double(idx);
  char key[32];
  snprintf(key, sizeof(key), "%lld", (long long)i);
  _tl_record_set(target, key, val);
}

void* _tl_print(void* p) {
  fputs(_tl_any_to_string(p), stdout);
  fflush(stdout);
  return NULL;
}

void* _tl_println(void* p) {
  fputs(_tl_any_to_string(p), stdout);
  fputc('\n', stdout);
  fflush(stdout);
  return NULL;
}

void* _tl_to_string_any(void* p) {
  return _tl_any_to_string(p);
}

void* _tl_add_any(void* a, void* b) {
  TLObjKind ka = a ? obj_kind_of(a) : TL_OBJ_DOUBLE;
  TLObjKind kb = b ? obj_kind_of(b) : TL_OBJ_DOUBLE;
  if ((a && ka == TL_OBJ_NONE) || (b && kb == TL_OBJ_NONE)) {
    return concat(_tl_any_to_string(a), _tl_any_to_string(b));
  }
  return _tl_box_double(_tl_unbox_double(a) + _tl_unbox_double(b));
}

void* _tl_sub_any(void* a, void* b) { return _tl_box_double(_tl_unbox_double(a) - _tl_unbox_double(b)); }
void* _tl_mul_any(void* a, void* b) { return _tl_box_double(_tl_unbox_double(a) * _tl_unbox_double(b)); }
void* _tl_div_any(void* a, void* b) { return _tl_box_double(_tl_unbox_double(a) / _tl_unbox_double(b)); }
void* _tl_mod_any(void* a, void* b) { return _tl_box_double(fmod(_tl_unbox_double(a), _tl_unbox_double(b))); }
void* _tl_pow_any(void* a, void* b) { return _tl_box_double(pow(_tl_unbox_double(a), _tl_unbox_double(b))); }
void* _tl_neg_any(void* a) { return _tl_box_double(-_tl_unbox_double(a)); }
void* _tl_lt_any(void* a, void* b) { return _tl_box_bool(_tl_unbox_double(a) < _tl_unbox_double(b)); }
void* _tl_le_any(void* a, void* b) { return _tl_box_bool(_tl_unbox_double(a) <= _tl_unbox_double(b)); }
void* _tl_gt_any(void* a, void* b) { return _tl_box_bool(_tl_unbox_double(a) > _tl_unbox_double(b)); }
void* _tl_ge_any(void* a, void* b) { return _tl_box_bool(_tl_unbox_double(a) >= _tl_unbox_double(b)); }
void* _tl_eq_box(void* a, void* b) { return _tl_box_bool(_tl_eq_any(a, b)); }
void* _tl_neq_box(void* a, void* b) { return _tl_box_bool(!_tl_eq_any(a, b)); }

/* ============================================================================
 * 8. Monadic & Algebraic Stdlib Helpers
 * ============================================================================ */

/* --- Option --- */
void* Option_Some(void* val) { return _tl_adt_new_named(0, "Some", 1, val); }
void* Option_pure(void* val) { return Option_Some(val); }
void* Option_None(void) { return _tl_adt_new_named(1, "None", 0); }
void* Option_isSome(void* opt) { return _tl_box_bool(adt_is(opt, "Some")); }
void* Option_isNone(void* opt) { return _tl_box_bool(!opt || adt_is(opt, "None")); }
void* Option_getOrElse(void* opt, void* fallback) {
  return adt_is(opt, "Some") ? _tl_adt_field(opt, 0) : fallback;
}
void* Option_map(void* opt, void* fn) {
  if (adt_is(opt, "Some")) {
    void* a[1] = { _tl_adt_field(opt, 0) };
    return Option_Some(invoke_closure_vec(fn, 1, a));
  }
  return Option_None();
}
void* Option_flatMap(void* opt, void* fn) {
  if (adt_is(opt, "Some")) {
    void* a[1] = { _tl_adt_field(opt, 0) };
    return invoke_closure_vec(fn, 1, a);
  }
  return Option_None();
}
void* Option_filter(void* opt, void* pred) {
  if (adt_is(opt, "Some")) {
    void* a[1] = { _tl_adt_field(opt, 0) };
    if (_tl_unbox_bool(invoke_closure_vec(pred, 1, a))) return opt;
  }
  return Option_None();
}
void* Option_flatten(void* opt) {
  return adt_is(opt, "Some") ? _tl_adt_field(opt, 0) : Option_None();
}
void* Option_orElse(void* opt, void* fallback) {
  return adt_is(opt, "Some") ? opt : fallback;
}
void* Option_fromNullable(void* val) {
  return val ? Option_Some(val) : Option_None();
}
void* Option_fold(void* opt, void* fallback, void* fn) {
  if (adt_is(opt, "Some")) {
    void* a[1] = { _tl_adt_field(opt, 0) };
    return invoke_closure_vec(fn, 1, a);
  }
  return fallback;
}
void* Option_toResult(void* opt, void* err) {
  return adt_is(opt, "Some") ? Result_Ok(_tl_adt_field(opt, 0)) : Result_Err(err);
}

/* --- Result --- */
void* Result_Ok(void* val) { return _tl_adt_new_named(0, "Ok", 1, val); }
void* Result_pure(void* val) { return Result_Ok(val); }
void* Result_Err(void* err) { return _tl_adt_new_named(1, "Err", 1, err); }
void* Result_isOk(void* res) { return _tl_box_bool(adt_is(res, "Ok")); }
void* Result_isErr(void* res) { return _tl_box_bool(!res || adt_is(res, "Err")); }
void* Result_getOrElse(void* res, void* fallback) {
  return adt_is(res, "Ok") ? _tl_adt_field(res, 0) : fallback;
}
void* Result_map(void* res, void* fn) {
  if (adt_is(res, "Ok")) {
    void* a[1] = { _tl_adt_field(res, 0) };
    return Result_Ok(invoke_closure_vec(fn, 1, a));
  }
  return res;
}
void* Result_mapError(void* res, void* fn) {
  if (adt_is(res, "Err")) {
    void* a[1] = { _tl_adt_field(res, 0) };
    return Result_Err(invoke_closure_vec(fn, 1, a));
  }
  return res;
}
void* Result_flatMap(void* res, void* fn) {
  if (adt_is(res, "Ok")) {
    void* a[1] = { _tl_adt_field(res, 0) };
    return invoke_closure_vec(fn, 1, a);
  }
  return res;
}
void* Result_orElse(void* res, void* fallback) {
  return adt_is(res, "Ok") ? res : fallback;
}
void* Result_fold(void* res, void* on_err, void* on_ok) {
  if (adt_is(res, "Ok")) {
    void* a[1] = { _tl_adt_field(res, 0) };
    return invoke_closure_vec(on_ok, 1, a);
  }
  if (adt_is(res, "Err")) {
    void* a[1] = { _tl_adt_field(res, 0) };
    return invoke_closure_vec(on_err, 1, a);
  }
  return NULL;
}
void* Result_toOption(void* res) {
  return adt_is(res, "Ok") ? Option_Some(_tl_adt_field(res, 0)) : Option_None();
}

/* --- Either --- */
void* Either_Left(void* val) { return _tl_adt_new_named(0, "Left", 1, val); }
void* Either_Right(void* val) { return _tl_adt_new_named(1, "Right", 1, val); }
void* Either_pure(void* val) { return Either_Right(val); }
void* Either_isLeft(void* e) { return _tl_box_bool(!e || adt_is(e, "Left")); }
void* Either_isRight(void* e) { return _tl_box_bool(adt_is(e, "Right")); }
void* Either_getOrElse(void* e, void* fallback) {
  return adt_is(e, "Right") ? _tl_adt_field(e, 0) : fallback;
}
void* Either_map(void* e, void* fn) {
  if (adt_is(e, "Right")) {
    void* a[1] = { _tl_adt_field(e, 0) };
    return Either_Right(invoke_closure_vec(fn, 1, a));
  }
  return e;
}
void* Either_mapLeft(void* e, void* fn) {
  if (adt_is(e, "Left")) {
    void* a[1] = { _tl_adt_field(e, 0) };
    return Either_Left(invoke_closure_vec(fn, 1, a));
  }
  return e;
}
void* Either_flatMap(void* e, void* fn) {
  if (adt_is(e, "Right")) {
    void* a[1] = { _tl_adt_field(e, 0) };
    return invoke_closure_vec(fn, 1, a);
  }
  return e;
}
void* Either_swap(void* e) {
  if (adt_is(e, "Right")) return Either_Left(_tl_adt_field(e, 0));
  if (adt_is(e, "Left")) return Either_Right(_tl_adt_field(e, 0));
  return e;
}
void* Either_fold(void* e, void* on_left, void* on_right) {
  if (adt_is(e, "Right")) {
    void* a[1] = { _tl_adt_field(e, 0) };
    return invoke_closure_vec(on_right, 1, a);
  }
  if (adt_is(e, "Left")) {
    void* a[1] = { _tl_adt_field(e, 0) };
    return invoke_closure_vec(on_left, 1, a);
  }
  return NULL;
}

/* --- Reader --- */
static void* make_monad_node(const char* monad, const char* kind, void* a, void* b) {
  void* r = _tl_record_new();
  _tl_record_set(r, "__monad", (void*)monad);
  _tl_record_set(r, "__kind", (void*)kind);
  _tl_record_set(r, "__a", a);
  _tl_record_set(r, "__b", b);
  return r;
}

void* Reader_pure(void* val) { return make_monad_node("Reader", "pure", val, NULL); }
void* Reader_ask(void) { return make_monad_node("Reader", "ask", NULL, NULL); }
void* Reader_asks(void* fn) { return make_monad_node("Reader", "asks", fn, NULL); }
void* Reader_map(void* rd, void* fn) { return make_monad_node("Reader", "map", rd, fn); }
void* Reader_flatMap(void* rd, void* fn) { return make_monad_node("Reader", "flatMap", rd, fn); }
void* Reader_run(void* rd, void* env_val) {
  if (!rd || obj_kind_of(rd) != TL_OBJ_RECORD) return rd;
  void* m = _tl_record_get(rd, "__monad");
  void* k = _tl_record_get(rd, "__kind");
  if (!m || strcmp(_tl_any_to_string(m), "Reader") != 0 || !k) return rd;
  const char* ks = _tl_any_to_string(k);
  void* a = _tl_record_get(rd, "__a");
  void* b = _tl_record_get(rd, "__b");
  if (strcmp(ks, "pure") == 0) return a;
  if (strcmp(ks, "ask") == 0) return env_val;
  if (strcmp(ks, "asks") == 0) {
    void* args[1] = { env_val };
    return invoke_closure_vec(a, 1, args);
  }
  if (strcmp(ks, "map") == 0) {
    void* v = Reader_run(a, env_val);
    void* args[1] = { v };
    return invoke_closure_vec(b, 1, args);
  }
  if (strcmp(ks, "flatMap") == 0) {
    void* v = Reader_run(a, env_val);
    void* args[1] = { v };
    void* next_r = invoke_closure_vec(b, 1, args);
    return Reader_run(next_r, env_val);
  }
  return rd;
}

/* --- Writer --- */
static void* make_writer(void* val, void* log_arr) {
  void* r = _tl_record_new();
  _tl_record_set(r, "__monad", (void*)"Writer");
  _tl_record_set(r, "val", val);
  _tl_record_set(r, "log", log_arr ? log_arr : _tl_array_new(0));
  return r;
}

void* Writer_pure(void* val) { return make_writer(val, _tl_array_new(0)); }
void* Writer_tell(void* msg) { return make_writer(NULL, _tl_array_new(1, msg)); }
void* Writer_value(void* w) { return w ? _tl_record_get(w, "val") : NULL; }
void* Writer_log(void* w) {
  void* l = w ? _tl_record_get(w, "log") : NULL;
  return l ? l : _tl_array_new(0);
}
void* Writer_run(void* w) {
  return _tl_array_new(2, Writer_value(w), Writer_log(w));
}
void* Writer_map(void* w, void* fn) {
  void* a[1] = { Writer_value(w) };
  return make_writer(invoke_closure_vec(fn, 1, a), Writer_log(w));
}
void* Writer_flatMap(void* w, void* fn) {
  void* a[1] = { Writer_value(w) };
  void* next_w = invoke_closure_vec(fn, 1, a);
  void* merged_log = Array_concat(Writer_log(w), Writer_log(next_w));
  return make_writer(Writer_value(next_w), merged_log);
}

/* --- State --- */
void* State_pure(void* val) { return make_monad_node("State", "pure", val, NULL); }
void* State_get(void) { return make_monad_node("State", "get", NULL, NULL); }
void* State_set(void* s) { return make_monad_node("State", "set", s, NULL); }
void* State_modify(void* fn) { return make_monad_node("State", "modify", fn, NULL); }
void* State_map(void* st, void* fn) { return make_monad_node("State", "map", st, fn); }
void* State_flatMap(void* st, void* fn) { return make_monad_node("State", "flatMap", st, fn); }
void* State_run(void* st, void* s) {
  if (!st || obj_kind_of(st) != TL_OBJ_RECORD) return _tl_array_new(2, NULL, s);
  void* m = _tl_record_get(st, "__monad");
  void* k = _tl_record_get(st, "__kind");
  if (!m || strcmp(_tl_any_to_string(m), "State") != 0 || !k) return _tl_array_new(2, NULL, s);
  const char* ks = _tl_any_to_string(k);
  void* a = _tl_record_get(st, "__a");
  void* b = _tl_record_get(st, "__b");
  if (strcmp(ks, "pure") == 0) return _tl_array_new(2, a, s);
  if (strcmp(ks, "get") == 0) return _tl_array_new(2, s, s);
  if (strcmp(ks, "set") == 0) return _tl_array_new(2, NULL, a);
  if (strcmp(ks, "modify") == 0) {
    void* args[1] = { s };
    return _tl_array_new(2, NULL, invoke_closure_vec(a, 1, args));
  }
  if (strcmp(ks, "map") == 0) {
    void* pair = State_run(a, s);
    void* val = array_get_idx(pair, 0);
    void* ns = array_get_idx(pair, 1);
    void* args[1] = { val };
    return _tl_array_new(2, invoke_closure_vec(b, 1, args), ns);
  }
  if (strcmp(ks, "flatMap") == 0) {
    void* pair = State_run(a, s);
    void* val = array_get_idx(pair, 0);
    void* ns = array_get_idx(pair, 1);
    void* args[1] = { val };
    void* next_st = invoke_closure_vec(b, 1, args);
    return State_run(next_st, ns);
  }
  return _tl_array_new(2, NULL, s);
}
void* State_evalState(void* st, void* s) { return array_get_idx(State_run(st, s), 0); }
void* State_execState(void* st, void* s) { return array_get_idx(State_run(st, s), 1); }

/* --- Task / IO --- */
void* Task_pure(void* val) { return make_monad_node("Task", "pure", val, NULL); }
void* Task_succeed(void* val) { return Task_pure(val); }
void* Task_delay(void* fn) { return make_monad_node("Task", "delay", fn, NULL); }
void* Task_map(void* t, void* fn) { return make_monad_node("Task", "map", t, fn); }
void* Task_flatMap(void* t, void* fn) { return make_monad_node("Task", "flatMap", t, fn); }
void* Task_run(void* t) {
  if (!t || obj_kind_of(t) != TL_OBJ_RECORD) return t;
  void* m = _tl_record_get(t, "__monad");
  void* k = _tl_record_get(t, "__kind");
  if (!m || strcmp(_tl_any_to_string(m), "Task") != 0 || !k) return t;
  const char* ks = _tl_any_to_string(k);
  void* a = _tl_record_get(t, "__a");
  void* b = _tl_record_get(t, "__b");
  if (strcmp(ks, "pure") == 0) return a;
  if (strcmp(ks, "delay") == 0) return invoke_closure_vec(a, 0, NULL);
  if (strcmp(ks, "map") == 0) {
    void* v = Task_run(a);
    void* args[1] = { v };
    return invoke_closure_vec(b, 1, args);
  }
  if (strcmp(ks, "flatMap") == 0) {
    void* v = Task_run(a);
    void* args[1] = { v };
    return Task_run(invoke_closure_vec(b, 1, args));
  }
  return t;
}

/* --- Setoid & Ord --- */
void* Setoid_equals(void* a, void* b) { return _tl_box_bool(_tl_eq_any(a, b)); }
void* Setoid_notEquals(void* a, void* b) { return _tl_box_bool(!_tl_eq_any(a, b)); }

static int ord_cmp_raw(void* a, void* b) {
  if (_tl_eq_any(a, b)) return 0;
  if (!a) return -1;
  if (!b) return 1;
  TLObjKind ka = obj_kind_of(a);
  TLObjKind kb = obj_kind_of(b);
  if (ka == TL_OBJ_NONE && kb == TL_OBJ_NONE) {
    int c = strcmp((const char*)a, (const char*)b);
    return c < 0 ? -1 : (c > 0 ? 1 : 0);
  }
  double da = _tl_unbox_double(a);
  double db = _tl_unbox_double(b);
  if (da < db) return -1;
  if (da > db) return 1;
  return 0;
}

void* Ord_compare(void* a, void* b) {
  int c = ord_cmp_raw(a, b);
  if (c < 0) return _tl_adt_new_named(0, "Less", 0);
  if (c > 0) return _tl_adt_new_named(2, "Greater", 0);
  return _tl_adt_new_named(1, "Equal", 0);
}
void* Ord_min(void* a, void* b) { return ord_cmp_raw(a, b) < 0 ? a : b; }
void* Ord_max(void* a, void* b) { return ord_cmp_raw(a, b) > 0 ? a : b; }
void* Ord_clamp(void* val, void* lo, void* hi) {
  if (ord_cmp_raw(val, lo) < 0) return lo;
  if (ord_cmp_raw(val, hi) > 0) return hi;
  return val;
}
void* Ord_between(void* val, void* lo, void* hi) {
  return _tl_box_bool(ord_cmp_raw(val, lo) >= 0 && ord_cmp_raw(val, hi) <= 0);
}
void* Ord_isLess(void* a, void* b) { return _tl_box_bool(ord_cmp_raw(a, b) < 0); }
void* Ord_isGreater(void* a, void* b) { return _tl_box_bool(ord_cmp_raw(a, b) > 0); }
void* Ord_isEqual(void* a, void* b) { return _tl_box_bool(ord_cmp_raw(a, b) == 0); }

/* --- Semigroup, Monoid & Group --- */
void* Semigroup_combine(void* a, void* b) {
  if (!a) return b;
  if (!b) return a;
  TLObjKind ka = obj_kind_of(a);
  TLObjKind kb = obj_kind_of(b);
  if (ka == TL_OBJ_DOUBLE && kb == TL_OBJ_DOUBLE) {
    return _tl_box_double(((TLBoxDouble*)a)->value + ((TLBoxDouble*)b)->value);
  }
  if (ka == TL_OBJ_BOOL && kb == TL_OBJ_BOOL) {
    return _tl_box_bool(((TLBoxBool*)a)->value && ((TLBoxBool*)b)->value);
  }
  if (ka == TL_OBJ_NONE && kb == TL_OBJ_NONE) {
    return concat((const char*)a, (const char*)b);
  }
  if (ka == TL_OBJ_ARRAY && kb == TL_OBJ_ARRAY) {
    return Array_concat(a, b);
  }
  if (ka == TL_OBJ_RECORD && kb == TL_OBJ_RECORD) {
    if (_tl_record_get(a, "length") && _tl_record_get(b, "length")) {
      return Array_concat(a, b);
    }
    void* combine_fn = _tl_record_get(a, "combine");
    if (combine_fn && obj_kind_of(combine_fn) == TL_OBJ_CLOSURE) {
      TLClosure* c = (TLClosure*)combine_fn;
      if (c->is_method) {
        void* args[2] = { a, b };
        return invoke_closure_vec(combine_fn, 2, args);
      }
      void* args[1] = { b };
      return invoke_closure_vec(combine_fn, 1, args);
    }
    void* merged = _tl_record_new();
    _tl_record_copy(merged, a);
    _tl_record_copy(merged, b);
    return merged;
  }
  return _tl_add_any(a, b);
}

void* SemiGroup_combine(void* a, void* b) { return Semigroup_combine(a, b); }

void* Semigroup_concatAll(void* arr, void* fallback) {
  size_t n = (size_t)len(arr);
  if (n == 0) return fallback;
  void* acc = array_get_idx(arr, 0);
  for (size_t i = 1; i < n; i++) {
    acc = Semigroup_combine(acc, array_get_idx(arr, i));
  }
  return acc;
}

void* Monoid_concatAll(void* arr, void* empty_val) {
  size_t n = (size_t)len(arr);
  void* acc = empty_val;
  for (size_t i = 0; i < n; i++) {
    acc = Semigroup_combine(acc, array_get_idx(arr, i));
  }
  return acc;
}

void* Monoid_empty(void* kind) {
  const char* ks = _tl_any_to_string(kind);
  if (strcmp(ks, "Sum") == 0) return _tl_box_double(0.0);
  if (strcmp(ks, "Product") == 0) return _tl_box_double(1.0);
  if (strcmp(ks, "String") == 0) return tl_strdup_scoped("");
  if (strcmp(ks, "Array") == 0) return _tl_array_new(0);
  if (strcmp(ks, "All") == 0) return _tl_box_bool(true);
  if (strcmp(ks, "Any") == 0) return _tl_box_bool(false);
  return NULL;
}

void* Monoid_All_combine(void* a, void* b) { return _tl_box_bool(_tl_unbox_bool(a) && _tl_unbox_bool(b)); }
void* Monoid_Any_combine(void* a, void* b) { return _tl_box_bool(_tl_unbox_bool(a) || _tl_unbox_bool(b)); }
void* Monoid_Sum_combine(void* a, void* b) { return _tl_box_double(_tl_unbox_double(a) + _tl_unbox_double(b)); }
void* Monoid_Product_combine(void* a, void* b) { return _tl_box_double(_tl_unbox_double(a) * _tl_unbox_double(b)); }
void* Monoid_String_combine(void* a, void* b) { return concat(_tl_any_to_string(a), _tl_any_to_string(b)); }
void* Monoid_Array_combine(void* a, void* b) { return Array_concat(a, b); }

void* Group_invert(void* a) {
  if (a && obj_kind_of(a) == TL_OBJ_RECORD) {
    void* inv = _tl_record_get(a, "invert");
    if (inv && obj_kind_of(inv) == TL_OBJ_CLOSURE) {
      TLClosure* c = (TLClosure*)inv;
      if (c->is_method) {
        void* args[1] = { a };
        return invoke_closure_vec(inv, 1, args);
      }
      return invoke_closure_vec(inv, 0, NULL);
    }
  }
  return _tl_box_double(-_tl_unbox_double(a));
}

void* Group_subtract(void* a, void* b) {
  if (a && b && obj_kind_of(a) == TL_OBJ_DOUBLE && obj_kind_of(b) == TL_OBJ_DOUBLE) {
    return _tl_box_double(((TLBoxDouble*)a)->value - ((TLBoxDouble*)b)->value);
  }
  return Semigroup_combine(a, Group_invert(b));
}

/* --- Functor, Contravariant, Applicative, Validation, Bifunctor, Foldable --- */
void* Functor_map(void* fa, void* fn) {
  if (adt_is(fa, "Some")) return Option_map(fa, fn);
  if (adt_is(fa, "None")) return fa;
  if (adt_is(fa, "Ok")) return Result_map(fa, fn);
  if (adt_is(fa, "Err") || adt_is(fa, "Left") || adt_is(fa, "Invalid")) return fa;
  if (adt_is(fa, "Right")) return Either_map(fa, fn);
  if (adt_is(fa, "Valid")) {
    void* a[1] = { _tl_adt_field(fa, 0) };
    return Validation_Valid(invoke_closure_vec(fn, 1, a));
  }
  if (fa && obj_kind_of(fa) == TL_OBJ_ARRAY) {
    return Array_map(fa, fn);
  }
  if (fa && obj_kind_of(fa) == TL_OBJ_RECORD && _tl_record_get(fa, "length")) {
    return Array_map(fa, fn);
  }
  return fa;
}

static void* contra_adapter(void* env, void* x) {
  void* fa = _tl_env_get(env, 0);
  void* fn = _tl_env_get(env, 1);
  void* a1[1] = { x };
  void* mapped = invoke_closure_vec(fn, 1, a1);
  void* a2[1] = { mapped };
  return invoke_closure_vec(fa, 1, a2);
}

void* Contravariant_contramap(void* fa, void* fn) {
  if (fa && obj_kind_of(fa) == TL_OBJ_RECORD) {
    void* cmap = _tl_record_get(fa, "cmap");
    if (cmap && obj_kind_of(cmap) == TL_OBJ_CLOSURE) {
      void* a[1] = { fn };
      return invoke_closure_vec(cmap, 1, a);
    }
  }
  void* env = _tl_env_alloc(2);
  _tl_env_set(env, 0, fa);
  _tl_env_set(env, 1, fn);
  return _tl_make_closure((void*)contra_adapter, env);
}

void* Applicative_ap(void* ff, void* fa) {
  if (adt_is(ff, "Some") && adt_is(fa, "Some")) {
    void* a[1] = { _tl_adt_field(fa, 0) };
    return Option_Some(invoke_closure_vec(_tl_adt_field(ff, 0), 1, a));
  }
  if (adt_is(ff, "None") || adt_is(fa, "None")) return Option_None();
  if (adt_is(ff, "Ok") && adt_is(fa, "Ok")) {
    void* a[1] = { _tl_adt_field(fa, 0) };
    return Result_Ok(invoke_closure_vec(_tl_adt_field(ff, 0), 1, a));
  }
  if (adt_is(ff, "Err")) return ff;
  if (adt_is(fa, "Err")) return fa;
  if (adt_is(ff, "Valid") && adt_is(fa, "Valid")) {
    void* a[1] = { _tl_adt_field(fa, 0) };
    return Validation_Valid(invoke_closure_vec(_tl_adt_field(ff, 0), 1, a));
  }
  if (adt_is(ff, "Invalid") && adt_is(fa, "Invalid")) {
    return Validation_Invalid(Array_concat(_tl_adt_field(ff, 0), _tl_adt_field(fa, 0)));
  }
  if (adt_is(ff, "Invalid")) return ff;
  if (adt_is(fa, "Invalid")) return fa;
  return fa;
}

void* Applicative_lift2(void* fn, void* fa, void* fb) {
  if (adt_is(fa, "Some") && adt_is(fb, "Some")) {
    void* a[2] = { _tl_adt_field(fa, 0), _tl_adt_field(fb, 0) };
    return Option_Some(invoke_closure_vec(fn, 2, a));
  }
  if (adt_is(fa, "None") || adt_is(fb, "None")) return Option_None();
  if (adt_is(fa, "Ok") && adt_is(fb, "Ok")) {
    void* a[2] = { _tl_adt_field(fa, 0), _tl_adt_field(fb, 0) };
    return Result_Ok(invoke_closure_vec(fn, 2, a));
  }
  if (adt_is(fa, "Err")) return fa;
  if (adt_is(fb, "Err")) return fb;
  if (adt_is(fa, "Valid") && adt_is(fb, "Valid")) {
    void* a[2] = { _tl_adt_field(fa, 0), _tl_adt_field(fb, 0) };
    return Validation_Valid(invoke_closure_vec(fn, 2, a));
  }
  if (adt_is(fa, "Invalid") && adt_is(fb, "Invalid")) {
    return Validation_Invalid(Array_concat(_tl_adt_field(fa, 0), _tl_adt_field(fb, 0)));
  }
  if (adt_is(fa, "Invalid")) return fa;
  if (adt_is(fb, "Invalid")) return fb;
  return fa;
}

void* Validation_Valid(void* val) { return _tl_adt_new_named(0, "Valid", 1, val); }
void* Validation_Invalid(void* err) {
  if (err && (obj_kind_of(err) == TL_OBJ_ARRAY || obj_kind_of(err) == TL_OBJ_NUM_ARRAY)) {
    return _tl_adt_new_named(1, "Invalid", 1, err);
  }
  return _tl_adt_new_named(1, "Invalid", 1, _tl_array_new(1, err));
}
void* Validation_isValid(void* v) { return _tl_box_bool(adt_is(v, "Valid")); }
void* Validation_isInvalid(void* v) { return _tl_box_bool(!v || adt_is(v, "Invalid")); }
void* Validation_accumulate(void* v1, void* v2, void* fn) {
  if (adt_is(v1, "Valid") && adt_is(v2, "Valid")) {
    void* a[2] = { _tl_adt_field(v1, 0), _tl_adt_field(v2, 0) };
    return Validation_Valid(invoke_closure_vec(fn, 2, a));
  }
  void* e1 = adt_is(v1, "Invalid") ? _tl_adt_field(v1, 0) : _tl_array_new(0);
  void* e2 = adt_is(v2, "Invalid") ? _tl_adt_field(v2, 0) : _tl_array_new(0);
  return Validation_Invalid(Array_concat(e1, e2));
}
void* Validation_getOrElse(void* v, void* fallback) {
  return adt_is(v, "Valid") ? _tl_adt_field(v, 0) : fallback;
}

void* Bifunctor_bimap(void* fab, void* f, void* g) {
  if (adt_is(fab, "Ok")) {
    void* a[1] = { _tl_adt_field(fab, 0) };
    return Result_Ok(invoke_closure_vec(g, 1, a));
  }
  if (adt_is(fab, "Err")) {
    void* a[1] = { _tl_adt_field(fab, 0) };
    return Result_Err(invoke_closure_vec(f, 1, a));
  }
  if (adt_is(fab, "Right")) {
    void* a[1] = { _tl_adt_field(fab, 0) };
    return Either_Right(invoke_closure_vec(g, 1, a));
  }
  if (adt_is(fab, "Left")) {
    void* a[1] = { _tl_adt_field(fab, 0) };
    return Either_Left(invoke_closure_vec(f, 1, a));
  }
  return fab;
}

void* Foldable_foldLeft(void* fa, void* init, void* fn) {
  if (fa && (obj_kind_of(fa) == TL_OBJ_ARRAY || obj_kind_of(fa) == TL_OBJ_NUM_ARRAY)) {
    size_t n = array_len_u(fa);
    void* acc = init;
    for (size_t i = 0; i < n; i++) {
      void* a[2] = { acc, array_get_idx(fa, i) };
      acc = invoke_closure_vec(fn, 2, a);
    }
    return acc;
  }
  if (adt_is(fa, "Some") || adt_is(fa, "Ok")) {
    void* a[2] = { init, _tl_adt_field(fa, 0) };
    return invoke_closure_vec(fn, 2, a);
  }
  return init;
}

/* ============================================================================
 * 9. Node HTTP Server Simulation Helpers
 * ============================================================================ */

void* Node_createApp(void) {
  void* app = _tl_record_new();
  _tl_record_set(app, "name", (void*)"TypeLangExpressServer");
  _tl_record_set(app, "_routes", _tl_array_new(0));
  _tl_record_set(app, "_middlewares", _tl_array_new(0));
  return app;
}

void* Node_get(void* app, void* path, void* handler) {
  if (app && obj_kind_of(app) == TL_OBJ_RECORD) {
    void* routes = _tl_record_get(app, "_routes");
    if (routes) {
      void* r = _tl_record_new();
      _tl_record_set(r, "method", (void*)"GET");
      _tl_record_set(r, "path", path);
      _tl_record_set(r, "handler", handler);
      _tl_record_set(app, "_routes", Array_push(routes, r));
    }
  }
  return NULL;
}

void* Node_post(void* app, void* path, void* handler) {
  if (app && obj_kind_of(app) == TL_OBJ_RECORD) {
    void* routes = _tl_record_get(app, "_routes");
    if (routes) {
      void* r = _tl_record_new();
      _tl_record_set(r, "method", (void*)"POST");
      _tl_record_set(r, "path", path);
      _tl_record_set(r, "handler", handler);
      _tl_record_set(app, "_routes", Array_push(routes, r));
    }
  }
  return NULL;
}

void* Node_use(void* app, void* mw) {
  if (app && obj_kind_of(app) == TL_OBJ_RECORD) {
    void* mws = _tl_record_get(app, "_middlewares");
    if (mws) {
      _tl_record_set(app, "_middlewares", Array_push(mws, mw));
    }
  }
  return NULL;
}

void* Node_listen(void* app, void* port, void* cb) {
  (void)app;
  int64_t p = (int64_t)_tl_unbox_double(port);
  fprintf(stdout, "[Express Engine] Server listening on port %lld\n", (long long)p);
  fflush(stdout);
  if (cb && obj_kind_of(cb) == TL_OBJ_CLOSURE) {
    invoke_closure_vec(cb, 0, NULL);
  }
  void* res = _tl_record_new();
  _tl_record_set(res, "port", _tl_box_double((double)p));
  return res;
}

void* Node_send(void* res, void* body) {
  (void)res;
  fprintf(stdout, "[HTTP Response] %s\n", _tl_any_to_string(body));
  fflush(stdout);
  return NULL;
}

void* Node_json(void* res, void* data) {
  (void)res;
  fprintf(stdout, "[HTTP JSON Response] %s\n", _tl_any_to_string(data));
  fflush(stdout);
  return NULL;
}

void* Node_status(void* res, void* code) {
  if (res) return res;
  void* r = _tl_record_new();
  _tl_record_set(r, "statusCode", code);
  return r;
}

void* Node_now(void) {
  return _tl_box_double(time_now());
}

/* ============================================================================
 * ABI-safe member dispatch & Self-hosting OS / FS / IO / String primitives
 * ============================================================================ */

void* _tl_call_member_argv(void* obj, const char* name, int32_t argc, void** argv) {
  return call_member_vec(obj, name, argc, argv);
}

void* _tl_call_member(void* obj, const char* name, int32_t argc, ...) {
  void* argv[8];
  va_list ap;
  va_start(ap, argc);
  int32_t n = argc < 0 ? 0 : (argc > 7 ? 7 : argc);
  for (int32_t i = 0; i < n; i++) {
    argv[i] = va_arg(ap, void*);
  }
  va_end(ap);
  return call_member_vec(obj, name, n, argv);
}

static int g_tl_argc = 0;
static char** g_tl_argv = NULL;

void tl_set_args(int argc, char** argv) {
  g_tl_argc = argc;
  g_tl_argv = argv;
}

double String_charCodeAt(const char* s, double idx) {
  if (!s) return -1.0;
  int64_t i = (int64_t)idx;
  size_t len_s = strlen(s);
  if (i < 0 || (size_t)i >= len_s) return -1.0;
  return (double)((unsigned char)s[i]);
}

char* String_fromCharCode(double code) {
  char* out = (char*)tl_alloc_zero(2u, NULL);
  int c = (int)code;
  out[0] = (char)(c & 0xff);
  out[1] = '\0';
  return out;
}

void* OS_args(void) {
  if (!g_tl_argv || g_tl_argc <= 1) {
    return array_alloc(0);
  }
  int start = 1;
  int count = g_tl_argc - start;
  TLArray* arr = array_alloc((size_t)count);
  for (int i = 0; i < count; i++) {
    arr->data[i] = g_tl_argv[start + i];
  }
  return arr;
}

double OS_argCount(void) {
  return (g_tl_argv && g_tl_argc > 1) ? (double)(g_tl_argc - 1) : 0.0;
}

void OS_exit(double code) {
  exit((int)code);
}

char* FS_readFile(const char* path) {
  if (!path) return tl_strdup_scoped("");
  FILE* fp = fopen(path, "rb");
  if (!fp) return tl_strdup_scoped("");
  if (fseek(fp, 0, SEEK_END) != 0) {
    fclose(fp);
    return tl_strdup_scoped("");
  }
  long sz = ftell(fp);
  if (sz < 0) {
    fclose(fp);
    return tl_strdup_scoped("");
  }
  if (fseek(fp, 0, SEEK_SET) != 0) {
    fclose(fp);
    return tl_strdup_scoped("");
  }
  char* buf = (char*)tl_alloc_zero((size_t)sz + 1u, NULL);
  size_t rd = fread(buf, 1, (size_t)sz, fp);
  buf[rd] = '\0';
  fclose(fp);
  return buf;
}

void FS_writeFile(const char* path, const char* content) {
  if (!path) return;
  FILE* fp = fopen(path, "wb");
  if (!fp) return;
  if (content) {
    size_t n = strlen(content);
    (void)fwrite(content, 1, n, fp);
  }
  fclose(fp);
}

void IO_eprintln(const char* msg) {
  fprintf(stderr, "%s\n", msg ? msg : "");
  fflush(stderr);
}

char* IO_readLine(void) {
  size_t cap = 128;
  size_t len = 0;
  char* buf = (char*)malloc(cap);
  if (!buf) return tl_strdup_scoped("");
  int ch;
  while ((ch = fgetc(stdin)) != EOF) {
    if (ch == '\n') break;
    if (len + 1 >= cap) {
      size_t ncap = cap * 2;
      char* nbuf = (char*)realloc(buf, ncap);
      if (!nbuf) break;
      buf = nbuf;
      cap = ncap;
    }
    buf[len++] = (char)ch;
  }
  if (len > 0 && buf[len - 1] == '\r') {
    len--;
  }
  buf[len] = '\0';
  char* out = tl_strdup_scoped(buf);
  free(buf);
  return out;
}

char* IO_prompt(const char* msg) {
  if (msg && msg[0] != '\0') {
    fputs(msg, stdout);
    fflush(stdout);
  }
  return IO_readLine();
}

char* IO_readAll(void) {
  size_t cap = 4096;
  size_t len = 0;
  char* buf = (char*)malloc(cap);
  if (!buf) return tl_strdup_scoped("");
  while (1) {
    if (len + 4096 + 1 > cap) {
      size_t ncap = cap * 2;
      char* nbuf = (char*)realloc(buf, ncap);
      if (!nbuf) break;
      buf = nbuf;
      cap = ncap;
    }
    size_t n = fread(buf + len, 1, 4096, stdin);
    if (n == 0) break;
    len += n;
  }
  buf[len] = '\0';
  char* out = tl_strdup_scoped(buf);
  free(buf);
  return out;
}

void _tl_panic(const char* msg, int32_t code) {
  fprintf(stderr, "panic: %s\n", msg ? msg : "runtime error");
  fflush(stderr);
  exit(code != 0 ? code : 1);
}

void _tl_print_str(const char* s) {
  fputs(s ? s : "", stdout);
  fflush(stdout);
}

void _tl_println_str(const char* s) {
  fputs(s ? s : "", stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

void _tl_print_num(double n) {
  fprintf(stdout, "%g", n);
  fflush(stdout);
}

void _tl_println_num(double n) {
  fprintf(stdout, "%g\n", n);
  fflush(stdout);
}

void _tl_print_bool(bool b) {
  fputs(b ? "true" : "false", stdout);
  fflush(stdout);
}

void _tl_println_bool(bool b) {
  fputs(b ? "true\n" : "false\n", stdout);
  fflush(stdout);
}

/* ============================================================================
 * 10. Extended Stdlib: Array, String, Map, Set, JSON, FS & OS
 * ============================================================================ */

/* --- Extended Array --- */
void* Array_reverse(void* arr) {
  if (!arr) return array_alloc(0);
  TLObjKind ok = obj_kind_of(arr);
  size_t n = array_len_u(arr);
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* src = (TLNumArray*)arr;
    TLNumArray* out = num_array_alloc(n);
    for (size_t i = 0; i < n; i++) {
      out->data[i] = src->data[n - 1u - i];
    }
    return out;
  }
  TLArray* out = array_alloc(n);
  for (size_t i = 0; i < n; i++) {
    out->data[i] = array_get_idx(arr, n - 1u - i);
  }
  return out;
}

double Array_indexOf(void* arr, void* val) {
  if (!arr) return -1.0;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    if (_tl_eq_any(array_get_idx(arr, i), val)) return (double)i;
  }
  return -1.0;
}

bool Array_includes(void* arr, void* val) {
  return Array_indexOf(arr, val) >= 0.0;
}

void* Array_find(void* arr, void* pred) {
  if (!arr || !pred) return NULL;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    void* el = array_get_idx(arr, i);
    void* argv[1] = { el };
    if (_tl_unbox_bool(invoke_closure_vec(pred, 1, argv))) return el;
  }
  return NULL;
}

bool Array_some(void* arr, void* pred) {
  if (!arr || !pred) return false;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    void* argv[1] = { array_get_idx(arr, i) };
    if (_tl_unbox_bool(invoke_closure_vec(pred, 1, argv))) return true;
  }
  return false;
}

bool Array_every(void* arr, void* pred) {
  if (!arr || !pred) return true;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    void* argv[1] = { array_get_idx(arr, i) };
    if (!_tl_unbox_bool(invoke_closure_vec(pred, 1, argv))) return false;
  }
  return true;
}

void* Array_flatMap(void* arr, void* fn) {
  return flatMap(arr, fn);
}

static int cmp_double_asc(const void* pa, const void* pb) {
  double a = *(const double*)pa;
  double b = *(const double*)pb;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

static int cmp_val_asc(const void* pa, const void* pb) {
  void* a = *(void* const*)pa;
  void* b = *(void* const*)pb;
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  TLObjKind ka = obj_kind_of(a);
  TLObjKind kb = obj_kind_of(b);
  if (ka == TL_OBJ_DOUBLE && kb == TL_OBJ_DOUBLE) {
    double da = ((TLBoxDouble*)a)->value;
    double db = ((TLBoxDouble*)b)->value;
    return da < db ? -1 : (da > db ? 1 : 0);
  }
  return strcmp(_tl_any_to_string(a), _tl_any_to_string(b));
}

void* Array_sort(void* arr) {
  if (!arr) return array_alloc(0);
  TLObjKind ok = obj_kind_of(arr);
  size_t n = array_len_u(arr);
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* src = (TLNumArray*)arr;
    TLNumArray* out = num_array_alloc(n);
    if (n > 0u) {
      memcpy(out->data, src->data, n * sizeof(double));
      qsort(out->data, n, sizeof(double), cmp_double_asc);
    }
    return out;
  }
  TLArray* out = array_alloc(n);
  for (size_t i = 0; i < n; i++) {
    out->data[i] = array_get_idx(arr, i);
  }
  if (n > 1u) {
    qsort(out->data, n, sizeof(void*), cmp_val_asc);
  }
  return out;
}

void* Array_range(double start, double end) {
  int64_t s = (int64_t)start;
  int64_t e = (int64_t)end;
  if (e <= s) return num_array_alloc(0);
  size_t n = (size_t)(e - s);
  TLNumArray* out = num_array_alloc(n);
  for (size_t i = 0; i < n; i++) {
    out->data[i] = (double)(s + (int64_t)i);
  }
  return out;
}

/* --- Extended String --- */
char* String_repeat(const char* s, double count) {
  if (!s) return tl_strdup_scoped("");
  int64_t n = (int64_t)count;
  if (n <= 0) return tl_strdup_scoped("");
  size_t slen = strlen(s);
  if (slen == 0u) return tl_strdup_scoped("");
  size_t total = slen * (size_t)n;
  char* out = (char*)tl_alloc_zero(total + 1u, NULL);
  for (int64_t i = 0; i < n; i++) {
    memcpy(out + ((size_t)i * slen), s, slen);
  }
  out[total] = '\0';
  return out;
}

char* String_padStart(const char* s, double target_len, const char* pad) {
  if (!s) s = "";
  if (!pad || pad[0] == '\0') pad = " ";
  size_t slen = strlen(s);
  int64_t tgt = (int64_t)target_len;
  if (tgt <= (int64_t)slen) return tl_strdup_scoped(s);
  size_t need = (size_t)(tgt - (int64_t)slen);
  size_t plen = strlen(pad);
  char* out = (char*)tl_alloc_zero((size_t)tgt + 1u, NULL);
  for (size_t i = 0; i < need; i++) {
    out[i] = pad[i % plen];
  }
  memcpy(out + need, s, slen);
  out[tgt] = '\0';
  return out;
}

char* String_padEnd(const char* s, double target_len, const char* pad) {
  if (!s) s = "";
  if (!pad || pad[0] == '\0') pad = " ";
  size_t slen = strlen(s);
  int64_t tgt = (int64_t)target_len;
  if (tgt <= (int64_t)slen) return tl_strdup_scoped(s);
  size_t need = (size_t)(tgt - (int64_t)slen);
  size_t plen = strlen(pad);
  char* out = (char*)tl_alloc_zero((size_t)tgt + 1u, NULL);
  memcpy(out, s, slen);
  for (size_t i = 0; i < need; i++) {
    out[slen + i] = pad[i % plen];
  }
  out[tgt] = '\0';
  return out;
}

double String_lastIndexOf(const char* s, const char* needle) {
  if (!s || !needle) return -1.0;
  size_t slen = strlen(s);
  size_t nlen = strlen(needle);
  if (nlen == 0u) return (double)slen;
  if (nlen > slen) return -1.0;
  for (size_t i = slen - nlen + 1u; i > 0u; i--) {
    size_t idx = i - 1u;
    if (memcmp(s + idx, needle, nlen) == 0) return (double)idx;
  }
  return -1.0;
}

char* String_replaceAll(const char* s, const char* search, const char* replacement) {
  if (!s) return tl_strdup_scoped("");
  if (!search) search = "";
  if (!replacement) replacement = "";
  size_t qlen = strlen(search);
  size_t rlen = strlen(replacement);
  if (qlen == 0u) {
    size_t slen = strlen(s);
    if (slen == 0u) return tl_strdup_scoped("");
    if (slen == 1u || rlen == 0u) return tl_strdup_scoped(s);
    size_t cap = slen + (slen - 1u) * rlen + 1u;
    char* out = (char*)tl_alloc_zero(cap, NULL);
    size_t pos = 0u;
    for (size_t i = 0; i < slen; i++) {
      if (i > 0u) { memcpy(out + pos, replacement, rlen); pos += rlen; }
      out[pos++] = s[i];
    }
    out[pos] = '\0';
    return out;
  }
  size_t count = 0u;
  const char* p = s;
  while ((p = strstr(p, search)) != NULL) {
    count++;
    p += qlen;
  }
  if (count == 0u) return tl_strdup_scoped(s);
  size_t slen = strlen(s);
  size_t out_len = slen + count * rlen - count * qlen;
  char* out = (char*)tl_alloc_zero(out_len + 1u, NULL);
  const char* cur = s;
  size_t pos = 0u;
  for (;;) {
    const char* hit = strstr(cur, search);
    if (!hit) {
      size_t tail = strlen(cur);
      if (tail > 0u) { memcpy(out + pos, cur, tail); pos += tail; }
      break;
    }
    size_t seg = (size_t)(hit - cur);
    if (seg > 0u) { memcpy(out + pos, cur, seg); pos += seg; }
    if (rlen > 0u) { memcpy(out + pos, replacement, rlen); pos += rlen; }
    cur = hit + qlen;
  }
  out[pos] = '\0';
  return out;
}

bool String_isEmpty(const char* s) {
  return !s || s[0] == '\0';
}

/* --- String-keyed Hash Map (deterministic insertion order) --- */
typedef struct {
  char* key;
  void* val;
  uint8_t alive;
} TLMapEntry;

typedef struct {
  TLMapEntry* entries;
  size_t entry_len;
  size_t entry_cap;
  size_t live_count;
  int32_t* buckets; /* -1 empty, -2 tombstone, >=0 index into entries */
  size_t bucket_cap;
} TLMap;

static uint64_t tl_fnv1a_str(const char* s) {
  uint64_t h = 14695981039346656037ULL;
  if (!s) return h;
  while (*s) {
    h ^= (unsigned char)*s++;
    h *= 1099511628211ULL;
  }
  return h;
}

static void tl_map_rehash(TLMap* m, size_t new_cap) {
  int32_t* nb = (int32_t*)malloc(new_cap * sizeof(int32_t));
  if (!nb) abort();
  for (size_t i = 0; i < new_cap; i++) nb[i] = -1;
  size_t mask = new_cap - 1u;
  for (size_t i = 0; i < m->entry_len; i++) {
    if (!m->entries[i].alive) continue;
    size_t slot = (size_t)(tl_fnv1a_str(m->entries[i].key) & mask);
    while (nb[slot] != -1) slot = (slot + 1u) & mask;
    nb[slot] = (int32_t)i;
  }
  free(m->buckets);
  m->buckets = nb;
  m->bucket_cap = new_cap;
}

void* Map_new(void) {
  TLMap* m = (TLMap*)calloc(1u, sizeof(TLMap));
  if (!m) abort();
  m->bucket_cap = 16u;
  m->buckets = (int32_t*)malloc(m->bucket_cap * sizeof(int32_t));
  if (!m->buckets) abort();
  for (size_t i = 0; i < m->bucket_cap; i++) m->buckets[i] = -1;
  m->entry_cap = 8u;
  m->entries = (TLMapEntry*)calloc(m->entry_cap, sizeof(TLMapEntry));
  if (!m->entries) abort();
  obj_register(m, TL_OBJ_MAP, false);
  return m;
}

static int32_t tl_map_find_entry(const TLMap* m, const char* key, size_t* out_bucket) {
  size_t mask = m->bucket_cap - 1u;
  size_t slot = (size_t)(tl_fnv1a_str(key) & mask);
  size_t first_tomb = (size_t)-1;
  for (;;) {
    int32_t idx = m->buckets[slot];
    if (idx == -1) {
      if (out_bucket) *out_bucket = (first_tomb != (size_t)-1) ? first_tomb : slot;
      return -1;
    }
    if (idx == -2) {
      if (first_tomb == (size_t)-1) first_tomb = slot;
    } else if (m->entries[idx].alive && strcmp(m->entries[idx].key, key) == 0) {
      if (out_bucket) *out_bucket = slot;
      return idx;
    }
    slot = (slot + 1u) & mask;
  }
}

void* Map_set(void* map, const char* key, void* val) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return map;
  if (!key) key = "";
  TLMap* m = (TLMap*)map;
  if ((m->entry_len + 1u) * 10u >= m->bucket_cap * 7u) {
    tl_map_rehash(m, m->bucket_cap * 2u);
  }
  size_t bucket = 0u;
  int32_t idx = tl_map_find_entry(m, key, &bucket);
  if (idx >= 0) {
    m->entries[idx].val = val;
    return map;
  }
  if (m->entry_len >= m->entry_cap) {
    size_t ncap = m->entry_cap * 2u;
    TLMapEntry* ne = (TLMapEntry*)realloc(m->entries, ncap * sizeof(TLMapEntry));
    if (!ne) abort();
    m->entries = ne;
    m->entry_cap = ncap;
  }
  int32_t new_idx = (int32_t)m->entry_len++;
  m->entries[new_idx].key = strdup(key);
  m->entries[new_idx].val = val;
  m->entries[new_idx].alive = 1u;
  m->buckets[bucket] = new_idx;
  m->live_count++;
  return map;
}

void* Map_get(void* map, const char* key) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return NULL;
  if (!key) key = "";
  TLMap* m = (TLMap*)map;
  int32_t idx = tl_map_find_entry(m, key, NULL);
  return idx >= 0 ? m->entries[idx].val : NULL;
}

bool Map_has(void* map, const char* key) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return false;
  if (!key) key = "";
  return tl_map_find_entry((const TLMap*)map, key, NULL) >= 0;
}

bool Map_delete(void* map, const char* key) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return false;
  if (!key) key = "";
  TLMap* m = (TLMap*)map;
  size_t bucket = 0u;
  int32_t idx = tl_map_find_entry(m, key, &bucket);
  if (idx < 0) return false;
  m->entries[idx].alive = 0u;
  m->entries[idx].val = NULL;
  m->buckets[bucket] = -2;
  m->live_count--;
  return true;
}

void* Map_keys(void* map) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return array_alloc(0);
  TLMap* m = (TLMap*)map;
  TLArray* out = array_alloc(m->live_count);
  size_t pos = 0u;
  for (size_t i = 0; i < m->entry_len; i++) {
    if (m->entries[i].alive) out->data[pos++] = tl_strdup_scoped(m->entries[i].key);
  }
  out->len = (int32_t)pos;
  return out;
}

void* Map_values(void* map) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return array_alloc(0);
  TLMap* m = (TLMap*)map;
  TLArray* out = array_alloc(m->live_count);
  size_t pos = 0u;
  for (size_t i = 0; i < m->entry_len; i++) {
    if (m->entries[i].alive) out->data[pos++] = m->entries[i].val;
  }
  out->len = (int32_t)pos;
  return out;
}

void* Map_entries(void* map) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return array_alloc(0);
  TLMap* m = (TLMap*)map;
  TLArray* out = array_alloc(m->live_count);
  size_t pos = 0u;
  for (size_t i = 0; i < m->entry_len; i++) {
    if (!m->entries[i].alive) continue;
    TLArray* pair = array_alloc(2u);
    pair->data[0] = tl_strdup_scoped(m->entries[i].key);
    pair->data[1] = m->entries[i].val;
    out->data[pos++] = pair;
  }
  out->len = (int32_t)pos;
  return out;
}

double Map_size(void* map) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return 0.0;
  return (double)((const TLMap*)map)->live_count;
}

void Map_clear(void* map) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return;
  TLMap* m = (TLMap*)map;
  for (size_t i = 0; i < m->entry_len; i++) {
    if (m->entries[i].key) free(m->entries[i].key);
    m->entries[i].key = NULL;
    m->entries[i].val = NULL;
    m->entries[i].alive = 0u;
  }
  m->entry_len = 0u;
  m->live_count = 0u;
  for (size_t i = 0; i < m->bucket_cap; i++) m->buckets[i] = -1;
}

/* --- Set (backed by TLMap for identical O(1) insertion-order semantics) --- */
static char* tl_set_key_for(void* val) {
  if (!val) return tl_strdup_scoped("n:");
  TLObjKind k = obj_kind_of(val);
  if (k == TL_OBJ_DOUBLE) return concat("d:", to_string(((TLBoxDouble*)val)->value));
  if (k == TL_OBJ_BOOL) return ((TLBoxBool*)val)->value ? tl_strdup_scoped("b:1") : tl_strdup_scoped("b:0");
  if (k == TL_OBJ_NONE) return concat("s:", (const char*)val);
  return concat("o:", _tl_any_to_string(val));
}

typedef struct {
  TLMap* inner;
} TLSet;

void* Set_new(void) {
  TLSet* s = (TLSet*)malloc(sizeof(TLSet));
  if (!s) abort();
  s->inner = (TLMap*)Map_new();
  obj_register(s, TL_OBJ_SET, false);
  return s;
}

void* Set_add(void* set, void* val) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return set;
  TLSet* s = (TLSet*)set;
  Map_set(s->inner, tl_set_key_for(val), val);
  return set;
}

bool Set_has(void* set, void* val) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return false;
  return Map_has(((TLSet*)set)->inner, tl_set_key_for(val));
}

bool Set_delete(void* set, void* val) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return false;
  return Map_delete(((TLSet*)set)->inner, tl_set_key_for(val));
}

void* Set_values(void* set) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return array_alloc(0);
  return Map_values(((TLSet*)set)->inner);
}

double Set_size(void* set) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return 0.0;
  return Map_size(((TLSet*)set)->inner);
}

void Set_clear(void* set) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return;
  Map_clear(((TLSet*)set)->inner);
}

/* --- JSON parser & serializer --- */
typedef struct {
  char* buf;
  size_t len;
  size_t cap;
} TLStrBuf;

static void sb_reserve(TLStrBuf* sb, size_t extra) {
  if (sb->len + extra + 1u <= sb->cap) return;
  size_t ncap = sb->cap ? sb->cap * 2u : 64u;
  while (ncap < sb->len + extra + 1u) ncap *= 2u;
  char* nb = (char*)realloc(sb->buf, ncap);
  if (!nb) abort();
  sb->buf = nb;
  sb->cap = ncap;
}

static void sb_push_char(TLStrBuf* sb, char c) {
  sb_reserve(sb, 1u);
  sb->buf[sb->len++] = c;
  sb->buf[sb->len] = '\0';
}

static void sb_push_str(TLStrBuf* sb, const char* s) {
  if (!s) return;
  size_t n = strlen(s);
  sb_reserve(sb, n);
  memcpy(sb->buf + sb->len, s, n);
  sb->len += n;
  sb->buf[sb->len] = '\0';
}

static void json_write_escaped_str(TLStrBuf* sb, const char* s) {
  sb_push_char(sb, '"');
  if (s) {
    while (*s) {
      unsigned char c = (unsigned char)*s++;
      if (c == '"') sb_push_str(sb, "\\\"");
      else if (c == '\\') sb_push_str(sb, "\\\\");
      else if (c == '\b') sb_push_str(sb, "\\b");
      else if (c == '\f') sb_push_str(sb, "\\f");
      else if (c == '\n') sb_push_str(sb, "\\n");
      else if (c == '\r') sb_push_str(sb, "\\r");
      else if (c == '\t') sb_push_str(sb, "\\t");
      else if (c < 0x20u) {
        char esc[8];
        snprintf(esc, sizeof(esc), "\\u%04x", (unsigned int)c);
        sb_push_str(sb, esc);
      } else {
        sb_push_char(sb, (char)c);
      }
    }
  }
  sb_push_char(sb, '"');
}

static void json_write_val(TLStrBuf* sb, void* val) {
  if (!val) { sb_push_str(sb, "null"); return; }
  TLObjKind k = obj_kind_of(val);
  if (k == TL_OBJ_DOUBLE) {
    double d = ((TLBoxDouble*)val)->value;
    if (isnan(d) || isinf(d)) sb_push_str(sb, "null");
    else sb_push_str(sb, to_string(d));
    return;
  }
  if (k == TL_OBJ_BOOL) {
    sb_push_str(sb, ((TLBoxBool*)val)->value ? "true" : "false");
    return;
  }
  if (k == TL_OBJ_CELL) {
    json_write_val(sb, ((TLCell*)val)->val);
    return;
  }
  if (k == TL_OBJ_NONE) {
    json_write_escaped_str(sb, (const char*)val);
    return;
  }
  if (k == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)val;
    sb_push_char(sb, '[');
    for (int32_t i = 0; i < a->len; i++) {
      if (i > 0) sb_push_char(sb, ',');
      json_write_val(sb, a->data ? a->data[i] : NULL);
    }
    sb_push_char(sb, ']');
    return;
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)val;
    sb_push_char(sb, '[');
    for (int32_t i = 0; i < a->len; i++) {
      if (i > 0) sb_push_char(sb, ',');
      double d = a->data ? a->data[i] : 0.0;
      if (isnan(d) || isinf(d)) sb_push_str(sb, "null");
      else sb_push_str(sb, to_string(d));
    }
    sb_push_char(sb, ']');
    return;
  }
  if (k == TL_OBJ_RECORD) {
    TLRecord* r = (TLRecord*)val;
    sb_push_char(sb, '{');
    for (size_t i = 0; i < r->len; i++) {
      if (i > 0) sb_push_char(sb, ',');
      json_write_escaped_str(sb, r->entries[i].key);
      sb_push_char(sb, ':');
      json_write_val(sb, r->entries[i].val);
    }
    sb_push_char(sb, '}');
    return;
  }
  if (k == TL_OBJ_MAP) {
    TLMap* m = (TLMap*)val;
    sb_push_char(sb, '{');
    bool first = true;
    for (size_t i = 0; i < m->entry_len; i++) {
      if (!m->entries[i].alive) continue;
      if (!first) sb_push_char(sb, ',');
      first = false;
      json_write_escaped_str(sb, m->entries[i].key);
      sb_push_char(sb, ':');
      json_write_val(sb, m->entries[i].val);
    }
    sb_push_char(sb, '}');
    return;
  }
  if (k == TL_OBJ_SET) {
    json_write_val(sb, Set_values(val));
    return;
  }
  if (k == TL_OBJ_ADT) {
    TLAdt* adt = (TLAdt*)val;
    sb_push_str(sb, "{\"tag\":");
    json_write_escaped_str(sb, adt->ctor_name ? adt->ctor_name : "");
    sb_push_str(sb, ",\"args\":[");
    for (int32_t i = 0; i < adt->arity; i++) {
      if (i > 0) sb_push_char(sb, ',');
      json_write_val(sb, adt->fields[i]);
    }
    sb_push_str(sb, "]}");
    return;
  }
  sb_push_str(sb, "null");
}

char* JSON_stringify(void* val) {
  TLStrBuf sb = { NULL, 0u, 0u };
  json_write_val(&sb, val);
  char* out = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("null");
  free(sb.buf);
  return out;
}

typedef struct {
  const char* s;
  size_t pos;
  size_t len;
  bool ok;
} TLJsonParser;

static void jp_skip_ws(TLJsonParser* p) {
  while (p->pos < p->len) {
    char c = p->s[p->pos];
    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') p->pos++;
    else break;
  }
}

static char* jp_parse_string(TLJsonParser* p) {
  jp_skip_ws(p);
  if (p->pos >= p->len || p->s[p->pos] != '"') { p->ok = false; return tl_strdup_scoped(""); }
  p->pos++;
  TLStrBuf sb = { NULL, 0u, 0u };
  while (p->pos < p->len) {
    char c = p->s[p->pos++];
    if (c == '"') {
      char* res = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("");
      free(sb.buf);
      return res;
    }
    if (c == '\\' && p->pos < p->len) {
      char e = p->s[p->pos++];
      if (e == '"' || e == '\\' || e == '/') sb_push_char(&sb, e);
      else if (e == 'b') sb_push_char(&sb, '\b');
      else if (e == 'f') sb_push_char(&sb, '\f');
      else if (e == 'n') sb_push_char(&sb, '\n');
      else if (e == 'r') sb_push_char(&sb, '\r');
      else if (e == 't') sb_push_char(&sb, '\t');
      else if (e == 'u' && p->pos + 4u <= p->len) {
        unsigned int code = 0u;
        for (int i = 0; i < 4; i++) {
          char h = p->s[p->pos++];
          code <<= 4;
          if (h >= '0' && h <= '9') code |= (unsigned int)(h - '0');
          else if (h >= 'a' && h <= 'f') code |= (unsigned int)(h - 'a' + 10);
          else if (h >= 'A' && h <= 'F') code |= (unsigned int)(h - 'A' + 10);
        }
        if (code < 0x80u) sb_push_char(&sb, (char)code);
        else sb_push_char(&sb, '?');
      } else {
        sb_push_char(&sb, e);
      }
    } else {
      sb_push_char(&sb, c);
    }
  }
  free(sb.buf);
  p->ok = false;
  return tl_strdup_scoped("");
}

static void* jp_parse_value(TLJsonParser* p) {
  jp_skip_ws(p);
  if (!p->ok || p->pos >= p->len) { p->ok = false; return NULL; }
  char c = p->s[p->pos];
  if (c == '"') return jp_parse_string(p);
  if (c == 't' && p->pos + 4u <= p->len && memcmp(p->s + p->pos, "true", 4) == 0) {
    p->pos += 4u;
    return _tl_box_bool(true);
  }
  if (c == 'f' && p->pos + 5u <= p->len && memcmp(p->s + p->pos, "false", 5) == 0) {
    p->pos += 5u;
    return _tl_box_bool(false);
  }
  if (c == 'n' && p->pos + 4u <= p->len && memcmp(p->s + p->pos, "null", 4) == 0) {
    p->pos += 4u;
    return NULL;
  }
  if (c == '[') {
    p->pos++;
    TLArray* arr = array_alloc(0);
    jp_skip_ws(p);
    if (p->pos < p->len && p->s[p->pos] == ']') { p->pos++; return arr; }
    for (;;) {
      void* el = jp_parse_value(p);
      if (!p->ok) return arr;
      array_append_in_place(arr, el);
      jp_skip_ws(p);
      if (p->pos < p->len && p->s[p->pos] == ',') { p->pos++; continue; }
      if (p->pos < p->len && p->s[p->pos] == ']') { p->pos++; break; }
      p->ok = false;
      break;
    }
    return arr;
  }
  if (c == '{') {
    p->pos++;
    void* rec = _tl_record_new();
    jp_skip_ws(p);
    if (p->pos < p->len && p->s[p->pos] == '}') { p->pos++; return rec; }
    for (;;) {
      char* key = jp_parse_string(p);
      if (!p->ok) return rec;
      jp_skip_ws(p);
      if (p->pos >= p->len || p->s[p->pos] != ':') { p->ok = false; return rec; }
      p->pos++;
      void* val = jp_parse_value(p);
      if (!p->ok) return rec;
      _tl_record_set(rec, key, val);
      jp_skip_ws(p);
      if (p->pos < p->len && p->s[p->pos] == ',') { p->pos++; continue; }
      if (p->pos < p->len && p->s[p->pos] == '}') { p->pos++; break; }
      p->ok = false;
      break;
    }
    return rec;
  }
  if (c == '-' || (c >= '0' && c <= '9')) {
    char* endp = NULL;
    double d = strtod(p->s + p->pos, &endp);
    if (!endp || endp == p->s + p->pos) { p->ok = false; return NULL; }
    p->pos = (size_t)(endp - p->s);
    return _tl_box_double(d);
  }
  p->ok = false;
  return NULL;
}

void* JSON_parse(const char* src) {
  if (!src) return NULL;
  TLJsonParser p = { src, 0u, strlen(src), true };
  void* val = jp_parse_value(&p);
  return p.ok ? val : NULL;
}

/* --- Extended FS & OS --- */
char* OS_env(const char* name) {
  if (!name || !name[0]) return tl_strdup_scoped("");
  const char* val = getenv(name);
  return val ? tl_strdup_scoped(val) : tl_strdup_scoped("");
}

bool FS_exists(const char* path) {
  if (!path || !path[0]) return false;
  struct stat st;
  return stat(path, &st) == 0;
}

void* FS_readDir(const char* path) {
  TLArray* out = array_alloc(0);
  if (!path || !path[0]) return out;
  DIR* d = opendir(path);
  if (!d) return out;
  struct dirent* ent;
  while ((ent = readdir(d)) != NULL) {
    if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
    array_append_in_place(out, tl_strdup_scoped(ent->d_name));
  }
  closedir(d);
  return out;
}

bool FS_mkdir(const char* path) {
  if (!path || !path[0]) return false;
  if (mkdir(path, 0755) == 0) return true;
  if (errno == EEXIST) return true;
  return false;
}

bool FS_remove(const char* path) {
  if (!path || !path[0]) return false;
  return remove(path) == 0;
}

/* ============================================================================
 * 10. OS.sleep, Network I/O (Net.*) & HTTP/1.1 Client/Server (HTTP.*)
 * ============================================================================ */

void OS_sleep(double ms) {
  if (ms <= 0.0 || isnan(ms)) return;
  int64_t total_ms = (int64_t)ms;
  struct timespec ts;
  ts.tv_sec = (time_t)(total_ms / 1000);
  ts.tv_nsec = (long)((total_ms % 1000) * 1000000LL);
  while (nanosleep(&ts, &ts) == -1 && errno == EINTR) {
  }
}

static const char* net_get_error(void) {
  return tls_state.net_last_error;
}

static void net_set_error(const char* msg) {
  if (!msg || !msg[0]) {
    tls_state.net_last_error[0] = '\0';
    return;
  }
  snprintf(tls_state.net_last_error, sizeof(tls_state.net_last_error), "%s", msg);
}

#if !defined(__wasi__)
static int tl_strncasecmp_ascii(const char* a, const char* b, size_t n) {
  for (size_t i = 0; i < n; i++) {
    unsigned char ca = (unsigned char)a[i];
    unsigned char cb = (unsigned char)b[i];
    if (ca >= 'A' && ca <= 'Z') ca = (unsigned char)(ca - 'A' + 'a');
    if (cb >= 'A' && cb <= 'Z') cb = (unsigned char)(cb - 'A' + 'a');
    if (ca != cb) return (int)ca - (int)cb;
    if (ca == 0) return 0;
  }
  return 0;
}
#endif

static void tl_trim_ascii_span(const char* s, size_t* start, size_t* end) {
  size_t st = *start;
  size_t en = *end;
  while (st < en && (s[st] == ' ' || s[st] == '\t' || s[st] == '\r' || s[st] == '\n')) st++;
  while (en > st && (s[en - 1] == ' ' || s[en - 1] == '\t' || s[en - 1] == '\r' || s[en - 1] == '\n')) en--;
  *start = st;
  *end = en;
}

static char* tl_strdup_range(const char* s, size_t len) {
  char* out = (char*)tl_alloc_zero(len + 1u, NULL);
  if (len > 0u && s) memcpy(out, s, len);
  out[len] = '\0';
  return out;
}

static char* tl_strdup_lower_range(const char* s, size_t len) {
  char* out = (char*)tl_alloc_zero(len + 1u, NULL);
  for (size_t i = 0; i < len; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c >= 'A' && c <= 'Z') c = (unsigned char)(c - 'A' + 'a');
    out[i] = (char)c;
  }
  out[len] = '\0';
  return out;
}

typedef struct {
  char* protocol;
  char* host;
  int port;
  char* path;
  char* query;
} TLUrlParts;

static TLUrlParts tl_parse_url_parts(const char* raw_url) {
  TLUrlParts out;
  out.protocol = tl_strdup_scoped("");
  out.host = tl_strdup_scoped("");
  out.port = 0;
  out.path = tl_strdup_scoped("/");
  out.query = tl_strdup_scoped("");
  if (!raw_url) return out;

  const char* s = raw_url;
  while (*s == ' ' || *s == '\t') s++;
  size_t slen = strlen(s);
  while (slen > 0 && (s[slen - 1] == ' ' || s[slen - 1] == '\t' || s[slen - 1] == '\r' || s[slen - 1] == '\n')) {
    slen--;
  }

  const char* proto_sep = NULL;
  for (size_t i = 0; i + 2 < slen; i++) {
    if (s[i] == ':' && s[i + 1] == '/' && s[i + 2] == '/') {
      proto_sep = s + i;
      break;
    }
  }
  if (proto_sep) {
    size_t plen = (size_t)(proto_sep - s);
    out.protocol = tl_strdup_lower_range(s, plen);
    s = proto_sep + 3;
    slen = slen - plen - 3u;
  }

  for (size_t i = 0; i < slen; i++) {
    if (s[i] == '#') {
      slen = i;
      break;
    }
  }

  size_t qpos = slen;
  for (size_t i = 0; i < slen; i++) {
    if (s[i] == '?') {
      qpos = i;
      break;
    }
  }
  if (qpos < slen) {
    out.query = tl_strdup_range(s + qpos + 1u, slen - qpos - 1u);
    slen = qpos;
  }

  size_t slash_pos = slen;
  for (size_t i = 0; i < slen; i++) {
    if (s[i] == '/') {
      slash_pos = i;
      break;
    }
  }
  if (slash_pos < slen) {
    out.path = tl_strdup_range(s + slash_pos, slen - slash_pos);
  } else {
    out.path = tl_strdup_scoped("/");
  }

  const char* auth = s;
  size_t auth_len = slash_pos;
  for (size_t i = 0; i < auth_len; i++) {
    if (auth[i] == '@') {
      auth += i + 1u;
      auth_len -= i + 1u;
      break;
    }
  }

  if (auth_len > 0 && auth[0] == '[') {
    size_t close_b = auth_len;
    for (size_t i = 1; i < auth_len; i++) {
      if (auth[i] == ']') { close_b = i; break; }
    }
    if (close_b < auth_len) {
      out.host = tl_strdup_range(auth + 1, close_b - 1u);
      if (close_b + 1u < auth_len && auth[close_b + 1u] == ':') {
        out.port = atoi(auth + close_b + 2u);
      }
    } else {
      out.host = tl_strdup_range(auth, auth_len);
    }
  } else {
    size_t colon_pos = auth_len;
    for (size_t i = auth_len; i > 0; i--) {
      if (auth[i - 1] == ':') {
        colon_pos = i - 1;
        break;
      }
    }
    if (colon_pos < auth_len) {
      out.host = tl_strdup_range(auth, colon_pos);
      size_t port_len = auth_len - colon_pos - 1u;
      if (port_len > 0 && port_len < 12) {
        char pbuf[16];
        memcpy(pbuf, auth + colon_pos + 1u, port_len);
        pbuf[port_len] = '\0';
        int p = atoi(pbuf);
        if (p > 0) out.port = p;
      }
    } else {
      out.host = tl_strdup_range(auth, auth_len);
    }
  }

  if (out.port <= 0) {
    if (strcmp(out.protocol, "https") == 0 || strcmp(out.protocol, "wss") == 0) out.port = 443;
    else if (strcmp(out.protocol, "http") == 0 || strcmp(out.protocol, "ws") == 0) out.port = 80;
  }
  return out;
}

void* Net_parseUrl(const char* url) {
  TLUrlParts p = tl_parse_url_parts(url);
  void* rec = _tl_record_new();
  _tl_record_set(rec, "protocol", p.protocol);
  _tl_record_set(rec, "host", p.host);
  _tl_record_set(rec, "port", _tl_box_double((double)p.port));
  _tl_record_set(rec, "path", p.path);
  _tl_record_set(rec, "query", p.query);
  return rec;
}

static bool tl_is_unreserved_byte(unsigned char b) {
  if (b >= 'A' && b <= 'Z') return true;
  if (b >= 'a' && b <= 'z') return true;
  if (b >= '0' && b <= '9') return true;
  return b == '-' || b == '_' || b == '.' || b == '~';
}

char* HTTP_urlEncode(const char* s) {
  if (!s) return tl_strdup_scoped("");
  static const char hex[] = "0123456789ABCDEF";
  TLStrBuf sb = { NULL, 0u, 0u };
  for (const unsigned char* p = (const unsigned char*)s; *p; p++) {
    unsigned char c = *p;
    if (tl_is_unreserved_byte(c)) {
      sb_push_char(&sb, (char)c);
    } else {
      sb_push_char(&sb, '%');
      sb_push_char(&sb, hex[(c >> 4) & 0x0f]);
      sb_push_char(&sb, hex[c & 0x0f]);
    }
  }
  char* out = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("");
  free(sb.buf);
  return out;
}

static int tl_hex_digit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

char* HTTP_urlDecode(const char* s) {
  if (!s) return tl_strdup_scoped("");
  TLStrBuf sb = { NULL, 0u, 0u };
  size_t n = strlen(s);
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    if (c == '+') {
      sb_push_char(&sb, ' ');
    } else if (c == '%' && i + 2u < n) {
      int h1 = tl_hex_digit(s[i + 1u]);
      int h2 = tl_hex_digit(s[i + 2u]);
      if (h1 >= 0 && h2 >= 0) {
        sb_push_char(&sb, (char)((h1 << 4) | h2));
        i += 2u;
      } else {
        sb_push_char(&sb, c);
      }
    } else {
      sb_push_char(&sb, c);
    }
  }
  char* out = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("");
  free(sb.buf);
  return out;
}

#if !defined(__wasi__)
static const char* tl_http_reason(int status) {
  switch (status) {
    case 200: return "OK";
    case 201: return "Created";
    case 204: return "No Content";
    case 301: return "Moved Permanently";
    case 302: return "Found";
    case 304: return "Not Modified";
    case 400: return "Bad Request";
    case 401: return "Unauthorized";
    case 403: return "Forbidden";
    case 404: return "Not Found";
    case 405: return "Method Not Allowed";
    case 500: return "Internal Server Error";
    case 502: return "Bad Gateway";
    case 503: return "Service Unavailable";
    default: return (status >= 200 && status < 300) ? "OK" : "Status";
  }
}
#endif

static void* tl_make_http_error_response(const char* err_msg) {
  net_set_error(err_msg);
  void* rec = _tl_record_new();
  _tl_record_set(rec, "status", _tl_box_double(0.0));
  _tl_record_set(rec, "ok", _tl_box_bool(false));
  _tl_record_set(rec, "body", tl_strdup_scoped(""));
  _tl_record_set(rec, "headers", Map_new());
  _tl_record_set(rec, "error", tl_strdup_scoped(err_msg ? err_msg : ""));
  return rec;
}

static void* tl_make_http_error_request(const char* err_msg) {
  net_set_error(err_msg);
  void* rec = _tl_record_new();
  _tl_record_set(rec, "method", tl_strdup_scoped(""));
  _tl_record_set(rec, "path", tl_strdup_scoped(""));
  _tl_record_set(rec, "query", tl_strdup_scoped(""));
  _tl_record_set(rec, "version", tl_strdup_scoped(""));
  _tl_record_set(rec, "headers", Map_new());
  _tl_record_set(rec, "body", tl_strdup_scoped(""));
  _tl_record_set(rec, "error", tl_strdup_scoped(err_msg ? err_msg : ""));
  return rec;
}

#if !defined(__wasi__)

#define TL_NET_MAX_SOCKETS 1024

typedef struct {
  bool in_use;
  bool is_listener;
  int fd;
  int timeout_ms;
  char* unread;
  size_t unread_len;
  size_t unread_pos;
} TLNetSlot;

static TLNetSlot g_net_slots[TL_NET_MAX_SOCKETS];

static int net_alloc_slot(int fd, bool is_listener) {
  TL_NET_LOCK();
  int handle = -1;
  for (int i = 0; i < TL_NET_MAX_SOCKETS; i++) {
    if (!g_net_slots[i].in_use) {
      g_net_slots[i].in_use = true;
      g_net_slots[i].is_listener = is_listener;
      g_net_slots[i].fd = fd;
      g_net_slots[i].timeout_ms = 0;
      g_net_slots[i].unread = NULL;
      g_net_slots[i].unread_len = 0u;
      g_net_slots[i].unread_pos = 0u;
      handle = i + 1;
      break;
    }
  }
  TL_NET_UNLOCK();
  return handle;
}

static int net_get_slot_fd(double handle, bool* out_is_listener) {
  int h = (int)handle;
  if (h < 1 || h > TL_NET_MAX_SOCKETS) return -1;
  TL_NET_LOCK();
  TLNetSlot* s = &g_net_slots[h - 1];
  int fd = -1;
  if (s->in_use) {
    fd = s->fd;
    if (out_is_listener) *out_is_listener = s->is_listener;
  }
  TL_NET_UNLOCK();
  return fd;
}

static int net_send_flags(void) {
#ifdef MSG_NOSIGNAL
  return MSG_NOSIGNAL;
#else
  return 0;
#endif
}

static bool net_write_all_fd(int fd, const char* data, size_t len) {
  size_t sent = 0u;
  while (sent < len) {
    ssize_t n = send(fd, data + sent, len - sent, net_send_flags());
    if (n < 0) {
      if (errno == EINTR) continue;
      net_set_error(strerror(errno));
      return false;
    }
    if (n == 0) {
      net_set_error("Socket write returned 0");
      return false;
    }
    sent += (size_t)n;
  }
  return true;
}

static int net_connect_tcp_fd(const char* host, int port, int timeout_ms) {
  if (!host || !host[0] || port <= 0 || port > 65535) {
    net_set_error("Invalid host or port");
    return -1;
  }
  char port_buf[16];
  snprintf(port_buf, sizeof(port_buf), "%d", port);

  struct addrinfo hints;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;

  struct addrinfo* res = NULL;
  int gai = getaddrinfo(host, port_buf, &hints, &res);
  if (gai != 0 || !res) {
    net_set_error(gai_strerror(gai));
    return -1;
  }

  int sockfd = -1;
  int last_errno = 0;
  for (struct addrinfo* p = res; p != NULL; p = p->ai_next) {
    int fd = socket(p->ai_family, p->ai_socktype, p->ai_protocol);
    if (fd < 0) {
      last_errno = errno;
      continue;
    }
    if (timeout_ms > 0) {
      struct timeval tv;
      tv.tv_sec = timeout_ms / 1000;
      tv.tv_usec = (timeout_ms % 1000) * 1000;
      setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
      setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
    }
    if (connect(fd, p->ai_addr, p->ai_addrlen) == 0) {
      sockfd = fd;
      break;
    }
    last_errno = errno;
    close(fd);
  }
  freeaddrinfo(res);
  if (sockfd < 0) {
    net_set_error(last_errno ? strerror(last_errno) : "Connection failed");
    return -1;
  }
  net_set_error("");
  return sockfd;
}

double Net_connect(const char* host, double port) {
  int fd = net_connect_tcp_fd(host, (int)port, 15000);
  if (fd < 0) return -1.0;
  int h = net_alloc_slot(fd, false);
  if (h < 0) {
    close(fd);
    net_set_error("Socket table full");
    return -1.0;
  }
  return (double)h;
}

double Net_listen(double port) {
  int p = (int)port;
  if (p < 0 || p > 65535) {
    net_set_error("Invalid port");
    return -1.0;
  }
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) {
    net_set_error(strerror(errno));
    return -1.0;
  }
  int yes = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_ANY);
  addr.sin_port = htons((uint16_t)p);

  if (bind(fd, (struct sockaddr*)&addr, sizeof(addr)) != 0) {
    net_set_error(strerror(errno));
    close(fd);
    return -1.0;
  }
  if (listen(fd, 16) != 0) {
    net_set_error(strerror(errno));
    close(fd);
    return -1.0;
  }
  int h = net_alloc_slot(fd, true);
  if (h < 0) {
    close(fd);
    net_set_error("Socket table full");
    return -1.0;
  }
  net_set_error("");
  return (double)h;
}

double Net_accept(double server_sock) {
  bool is_listener = false;
  int sfd = net_get_slot_fd(server_sock, &is_listener);
  if (sfd < 0 || !is_listener) {
    net_set_error("Invalid listener handle");
    return -1.0;
  }
  struct sockaddr_storage client_addr;
  socklen_t addrlen = sizeof(client_addr);
  int cfd = -1;
  for (;;) {
    cfd = accept(sfd, (struct sockaddr*)&client_addr, &addrlen);
    if (cfd < 0 && errno == EINTR) continue;
    break;
  }
  if (cfd < 0) {
    net_set_error(strerror(errno));
    return -1.0;
  }
  int h = net_alloc_slot(cfd, false);
  if (h < 0) {
    close(cfd);
    net_set_error("Socket table full");
    return -1.0;
  }
  net_set_error("");
  return (double)h;
}

double Net_send(double sock, const char* data) {
  bool is_listener = false;
  int fd = net_get_slot_fd(sock, &is_listener);
  if (fd < 0 || is_listener) {
    net_set_error("Invalid socket handle");
    return -1.0;
  }
  if (!data) return 0.0;
  size_t len_d = strlen(data);
  if (!net_write_all_fd(fd, data, len_d)) {
    return -1.0;
  }
  net_set_error("");
  return (double)len_d;
}

static ssize_t net_slot_read_once(double handle, int fd, char* buf, size_t cap) {
  int h = (int)handle;
  if (h >= 1 && h <= TL_NET_MAX_SOCKETS) {
    TL_NET_LOCK();
    TLNetSlot* s = &g_net_slots[h - 1];
    if (s->in_use && s->unread && s->unread_pos < s->unread_len) {
      size_t avail = s->unread_len - s->unread_pos;
      size_t take = avail < cap ? avail : cap;
      memcpy(buf, s->unread + s->unread_pos, take);
      s->unread_pos += take;
      if (s->unread_pos >= s->unread_len) {
        free(s->unread);
        s->unread = NULL;
        s->unread_len = 0u;
        s->unread_pos = 0u;
      }
      TL_NET_UNLOCK();
      return (ssize_t)take;
    }
    TL_NET_UNLOCK();
  }
  ssize_t n;
  do {
    n = recv(fd, buf, cap, 0);
  } while (n < 0 && errno == EINTR);
  return n;
}

char* Net_recv(double sock, double max_bytes) {
  bool is_listener = false;
  int fd = net_get_slot_fd(sock, &is_listener);
  if (fd < 0 || is_listener) {
    net_set_error("Invalid socket handle");
    return tl_strdup_scoped("");
  }
  size_t cap = (max_bytes > 0.0) ? (size_t)max_bytes : 4096u;
  if (cap > 4194304u) cap = 4194304u;
  char* buf = (char*)malloc(cap + 1u);
  if (!buf) abort();
  ssize_t n = net_slot_read_once(sock, fd, buf, cap);
  if (n < 0) {
    net_set_error(strerror(errno));
    free(buf);
    return tl_strdup_scoped("");
  }
  buf[(size_t)n] = '\0';
  char* out = tl_strdup_range(buf, (size_t)n);
  free(buf);
  net_set_error("");
  return out;
}

char* Net_recvAll(double sock, double max_bytes) {
  bool is_listener = false;
  int fd = net_get_slot_fd(sock, &is_listener);
  if (fd < 0 || is_listener) {
    net_set_error("Invalid socket handle");
    return tl_strdup_scoped("");
  }
  size_t cap = (max_bytes > 0.0) ? (size_t)max_bytes : 1048576u;
  if (cap > 16777216u) cap = 16777216u;
  TLStrBuf sb = { NULL, 0u, 0u };
  char tmp[4096];
  while (sb.len < cap) {
    size_t want = cap - sb.len;
    if (want > sizeof(tmp)) want = sizeof(tmp);
    ssize_t n = net_slot_read_once(sock, fd, tmp, want);
    if (n < 0) {
      net_set_error(strerror(errno));
      break;
    }
    if (n == 0) break;
    sb_reserve(&sb, (size_t)n);
    memcpy(sb.buf + sb.len, tmp, (size_t)n);
    sb.len += (size_t)n;
    sb.buf[sb.len] = '\0';
  }
  char* out = sb.buf ? tl_strdup_range(sb.buf, sb.len) : tl_strdup_scoped("");
  free(sb.buf);
  return out;
}

void Net_close(double sock) {
  int h = (int)sock;
  if (h < 1 || h > TL_NET_MAX_SOCKETS) return;
  int fd = -1;
  char* unread = NULL;
  TL_NET_LOCK();
  TLNetSlot* s = &g_net_slots[h - 1];
  if (s->in_use) {
    fd = s->fd;
    unread = s->unread;
    memset(s, 0, sizeof(*s));
  }
  TL_NET_UNLOCK();
  if (fd >= 0) close(fd);
  free(unread);
}

double Net_localPort(double sock) {
  int fd = net_get_slot_fd(sock, NULL);
  if (fd < 0) {
    net_set_error("Invalid socket handle");
    return -1.0;
  }
  struct sockaddr_storage ss;
  socklen_t len_ss = sizeof(ss);
  if (getsockname(fd, (struct sockaddr*)&ss, &len_ss) != 0) {
    net_set_error(strerror(errno));
    return -1.0;
  }
  if (ss.ss_family == AF_INET) {
    return (double)ntohs(((struct sockaddr_in*)&ss)->sin_port);
  }
  if (ss.ss_family == AF_INET6) {
    return (double)ntohs(((struct sockaddr_in6*)&ss)->sin6_port);
  }
  return -1.0;
}

bool Net_setTimeout(double sock, double ms) {
  int h = (int)sock;
  if (h < 1 || h > TL_NET_MAX_SOCKETS) {
    net_set_error("Invalid socket handle");
    return false;
  }
  int m = ms > 0.0 ? (int)ms : 0;
  TL_NET_LOCK();
  TLNetSlot* s = &g_net_slots[h - 1];
  int fd = -1;
  if (s->in_use) {
    s->timeout_ms = m;
    fd = s->fd;
  }
  TL_NET_UNLOCK();
  if (fd < 0) {
    net_set_error("Invalid socket handle");
    return false;
  }
  struct timeval tv;
  tv.tv_sec = m / 1000;
  tv.tv_usec = (m % 1000) * 1000;
  if (setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv)) != 0 ||
      setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv)) != 0) {
    net_set_error(strerror(errno));
    return false;
  }
  net_set_error("");
  return true;
}

char* Net_resolve(const char* host) {
  if (!host || !host[0]) {
    net_set_error("Empty host");
    return tl_strdup_scoped("");
  }
  struct addrinfo hints;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_INET;
  hints.ai_socktype = SOCK_STREAM;
  struct addrinfo* res = NULL;
  int rc = getaddrinfo(host, NULL, &hints, &res);
  if (rc != 0 || !res) {
    hints.ai_family = AF_UNSPEC;
    rc = getaddrinfo(host, NULL, &hints, &res);
    if (rc != 0 || !res) {
      net_set_error(gai_strerror(rc));
      return tl_strdup_scoped("");
    }
  }
  char ipbuf[INET6_ADDRSTRLEN] = "";
  if (res->ai_family == AF_INET) {
    struct sockaddr_in* in4 = (struct sockaddr_in*)res->ai_addr;
    inet_ntop(AF_INET, &in4->sin_addr, ipbuf, sizeof(ipbuf));
  } else if (res->ai_family == AF_INET6) {
    struct sockaddr_in6* in6 = (struct sockaddr_in6*)res->ai_addr;
    inet_ntop(AF_INET6, &in6->sin6_addr, ipbuf, sizeof(ipbuf));
  }
  freeaddrinfo(res);
  if (!ipbuf[0]) {
    net_set_error("Failed to format resolved IP");
    return tl_strdup_scoped("");
  }
  net_set_error("");
  return tl_strdup_scoped(ipbuf);
}

char* Net_lastError(void) {
  return tl_strdup_scoped(net_get_error());
}

static size_t tl_find_header_end(const char* buf, size_t len, size_t* sep_len) {
  for (size_t i = 0; i + 3u < len; i++) {
    if (buf[i] == '\r' && buf[i + 1] == '\n' && buf[i + 2] == '\r' && buf[i + 3] == '\n') {
      *sep_len = 4u;
      return i;
    }
  }
  for (size_t i = 0; i + 1u < len; i++) {
    if (buf[i] == '\n' && buf[i + 1] == '\n') {
      *sep_len = 2u;
      return i;
    }
  }
  return (size_t)-1;
}

static char* tl_decode_chunked_body(const char* raw, size_t raw_len, size_t* out_len) {
  TLStrBuf sb = { NULL, 0u, 0u };
  size_t pos = 0u;
  while (pos < raw_len) {
    size_t line_end = pos;
    while (line_end < raw_len && raw[line_end] != '\n') line_end++;
    size_t hex_len = 0u;
    bool valid = false;
    for (size_t i = pos; i < line_end; i++) {
      char c = raw[i];
      if (c == ';' || c == '\r') break;
      int d = tl_hex_digit(c);
      if (d >= 0) {
        hex_len = (hex_len << 4) | (size_t)d;
        valid = true;
      }
    }
    pos = (line_end < raw_len) ? (line_end + 1u) : raw_len;
    if (!valid || hex_len == 0u) break;
    if (pos + hex_len > raw_len) hex_len = raw_len - pos;
    sb_reserve(&sb, hex_len);
    memcpy(sb.buf + sb.len, raw + pos, hex_len);
    sb.len += hex_len;
    sb.buf[sb.len] = '\0';
    pos += hex_len;
    if (pos < raw_len && raw[pos] == '\r') pos++;
    if (pos < raw_len && raw[pos] == '\n') pos++;
  }
  *out_len = sb.len;
  char* res = sb.buf ? tl_strdup_range(sb.buf, sb.len) : tl_strdup_scoped("");
  free(sb.buf);
  return res;
}

static void* http_request_impl(const char* method, const char* url, void* headers, const char* body, int redirects_left) {
  TLUrlParts u = tl_parse_url_parts(url);
  if (strcmp(u.protocol, "https") == 0) {
    return tl_make_http_error_response("HTTPS requires TLS runtime (use http:// in native C binary)");
  }
  if (!u.host[0]) {
    return tl_make_http_error_response("Invalid URL host");
  }
  int port = u.port > 0 ? u.port : 80;
  int fd = net_connect_tcp_fd(u.host, port, 20000);
  if (fd < 0) {
    const char* err = net_get_error();
    return tl_make_http_error_response(err[0] ? err : "TCP connect failed");
  }

  const char* m = (method && method[0]) ? method : "GET";
  const char* b = body ? body : "";
  size_t blen = strlen(b);

  TLStrBuf req = { NULL, 0u, 0u };
  sb_push_str(&req, m);
  sb_push_char(&req, ' ');
  sb_push_str(&req, u.path && u.path[0] ? u.path : "/");
  if (u.query && u.query[0]) {
    sb_push_char(&req, '?');
    sb_push_str(&req, u.query);
  }
  sb_push_str(&req, " HTTP/1.1\r\nHost: ");
  sb_push_str(&req, u.host);
  if (port != 80) {
    char pbuf[16];
    snprintf(pbuf, sizeof(pbuf), ":%d", port);
    sb_push_str(&req, pbuf);
  }
  sb_push_str(&req, "\r\n");

  bool has_ua = false;
  bool has_ct = false;
  if (headers && obj_kind_of(headers) == TL_OBJ_MAP) {
    TLMap* hm = (TLMap*)headers;
    for (size_t i = 0; i < hm->entry_len; i++) {
      if (!hm->entries[i].alive || !hm->entries[i].key) continue;
      const char* hk = hm->entries[i].key;
      const char* hv = hm->entries[i].val ? _tl_any_to_string(hm->entries[i].val) : "";
      size_t klen = strlen(hk);
      if (klen == 10 && tl_strncasecmp_ascii(hk, "user-agent", 10) == 0) has_ua = true;
      if (klen == 12 && tl_strncasecmp_ascii(hk, "content-type", 12) == 0) has_ct = true;
      sb_push_str(&req, hk);
      sb_push_str(&req, ": ");
      sb_push_str(&req, hv);
      sb_push_str(&req, "\r\n");
    }
  }
  if (!has_ua) sb_push_str(&req, "User-Agent: TypeLang/1.0\r\n");
  sb_push_str(&req, "Connection: close\r\n");
  if (blen > 0u) {
    if (!has_ct) sb_push_str(&req, "Content-Type: text/plain; charset=utf-8\r\n");
    char clen[64];
    snprintf(clen, sizeof(clen), "Content-Length: %zu\r\n", blen);
    sb_push_str(&req, clen);
  }
  sb_push_str(&req, "\r\n");
  if (blen > 0u) {
    sb_reserve(&req, blen);
    memcpy(req.buf + req.len, b, blen);
    req.len += blen;
    req.buf[req.len] = '\0';
  }

  bool wrote = net_write_all_fd(fd, req.buf, req.len);
  free(req.buf);
  if (!wrote) {
    close(fd);
    const char* err = net_get_error();
    return tl_make_http_error_response(err[0] ? err : "HTTP write failed");
  }

  TLStrBuf raw = { NULL, 0u, 0u };
  char chunk[4096];
  for (;;) {
    ssize_t n = recv(fd, chunk, sizeof(chunk), 0);
    if (n < 0) {
      if (errno == EINTR) continue;
      net_set_error(strerror(errno));
      break;
    }
    if (n == 0) break;
    sb_reserve(&raw, (size_t)n);
    memcpy(raw.buf + raw.len, chunk, (size_t)n);
    raw.len += (size_t)n;
    raw.buf[raw.len] = '\0';
    if (raw.len > 16777216u) break;
  }
  close(fd);

  if (!raw.buf || raw.len == 0u) {
    free(raw.buf);
    return tl_make_http_error_response("Empty HTTP response");
  }

  size_t sep_len = 0u;
  size_t hdr_end = tl_find_header_end(raw.buf, raw.len, &sep_len);
  if (hdr_end == (size_t)-1) {
    free(raw.buf);
    return tl_make_http_error_response("Malformed HTTP response");
  }

  int status = 0;
  size_t line_end = 0u;
  while (line_end < hdr_end && raw.buf[line_end] != '\n') line_end++;
  for (size_t i = 0; i < line_end; i++) {
    if (raw.buf[i] == ' ') {
      status = atoi(raw.buf + i + 1);
      break;
    }
  }

  void* resp_headers = Map_new();
  bool is_chunked = false;
  const char* location = NULL;
  size_t pos = line_end + 1u;
  while (pos < hdr_end) {
    size_t nl = pos;
    while (nl < hdr_end && raw.buf[nl] != '\n') nl++;
    size_t colon = pos;
    while (colon < nl && raw.buf[colon] != ':') colon++;
    if (colon < nl) {
      size_t kst = pos, ken = colon;
      tl_trim_ascii_span(raw.buf, &kst, &ken);
      size_t vst = colon + 1u, ven = nl;
      tl_trim_ascii_span(raw.buf, &vst, &ven);
      char* lkey = tl_strdup_lower_range(raw.buf + kst, ken - kst);
      char* val = tl_strdup_range(raw.buf + vst, ven - vst);
      Map_set(resp_headers, lkey, val);
      if (strcmp(lkey, "transfer-encoding") == 0 && strstr(val, "chunked") != NULL) {
        is_chunked = true;
      }
      if (strcmp(lkey, "location") == 0) {
        location = val;
      }
    }
    pos = nl + 1u;
  }

  if (redirects_left > 0 && location && location[0] &&
      (status == 301 || status == 302 || status == 303 || status == 307 || status == 308)) {
    char* next_url = NULL;
    if (strncmp(location, "http://", 7) == 0 || strncmp(location, "https://", 8) == 0) {
      next_url = tl_strdup_scoped(location);
    } else {
      TLStrBuf nb = { NULL, 0u, 0u };
      sb_push_str(&nb, "http://");
      sb_push_str(&nb, u.host);
      if (port != 80) {
        char pbuf[16];
        snprintf(pbuf, sizeof(pbuf), ":%d", port);
        sb_push_str(&nb, pbuf);
      }
      if (location[0] != '/') sb_push_char(&nb, '/');
      sb_push_str(&nb, location);
      next_url = tl_strdup_scoped(nb.buf);
      free(nb.buf);
    }
    free(raw.buf);
    return http_request_impl(status == 303 ? "GET" : m, next_url, headers, status == 303 ? "" : b, redirects_left - 1);
  }

  const char* raw_body = raw.buf + hdr_end + sep_len;
  size_t raw_body_len = raw.len - hdr_end - sep_len;
  char* final_body = NULL;
  if (is_chunked) {
    size_t dec_len = 0u;
    final_body = tl_decode_chunked_body(raw_body, raw_body_len, &dec_len);
  } else {
    final_body = tl_strdup_range(raw_body, raw_body_len);
  }
  free(raw.buf);

  net_set_error("");
  void* rec = _tl_record_new();
  _tl_record_set(rec, "status", _tl_box_double((double)status));
  _tl_record_set(rec, "ok", _tl_box_bool(status >= 200 && status < 300));
  _tl_record_set(rec, "body", final_body);
  _tl_record_set(rec, "headers", resp_headers);
  _tl_record_set(rec, "error", tl_strdup_scoped(""));
  return rec;
}

void* HTTP_get(const char* url) {
  return http_request_impl("GET", url, NULL, "", 5);
}

void* HTTP_post(const char* url, const char* body) {
  return http_request_impl("POST", url, NULL, body ? body : "", 5);
}

void* HTTP_request(const char* method, const char* url, void* headers, const char* body) {
  return http_request_impl(method, url, headers, body, 5);
}

void* HTTP_readRequest(double sock) {
  bool is_listener = false;
  int fd = net_get_slot_fd(sock, &is_listener);
  if (fd < 0 || is_listener) {
    return tl_make_http_error_request("Invalid socket handle");
  }

  TLStrBuf acc = { NULL, 0u, 0u };
  size_t sep_len = 0u;
  size_t hdr_end = (size_t)-1;
  char tmp[4096];

  while ((hdr_end = tl_find_header_end(acc.buf ? acc.buf : "", acc.len, &sep_len)) == (size_t)-1) {
    ssize_t n = net_slot_read_once(sock, fd, tmp, sizeof(tmp));
    if (n <= 0) {
      if (n < 0) net_set_error(strerror(errno));
      break;
    }
    sb_reserve(&acc, (size_t)n);
    memcpy(acc.buf + acc.len, tmp, (size_t)n);
    acc.len += (size_t)n;
    acc.buf[acc.len] = '\0';
    if (acc.len > 1048576u) {
      free(acc.buf);
      return tl_make_http_error_request("HTTP request headers too large");
    }
  }

  if (hdr_end == (size_t)-1) {
    free(acc.buf);
    const char* err = net_get_error();
    return tl_make_http_error_request(err[0] ? err : "Incomplete HTTP request headers");
  }

  size_t line_end = 0u;
  while (line_end < hdr_end && acc.buf[line_end] != '\n') line_end++;
  size_t rl_st = 0u, rl_en = line_end;
  tl_trim_ascii_span(acc.buf, &rl_st, &rl_en);

  size_t sp1 = rl_st;
  while (sp1 < rl_en && acc.buf[sp1] != ' ') sp1++;
  size_t sp2 = (sp1 < rl_en) ? (sp1 + 1u) : rl_en;
  while (sp2 < rl_en && acc.buf[sp2] != ' ') sp2++;

  char* req_method = tl_strdup_range(acc.buf + rl_st, sp1 - rl_st);
  size_t target_st = (sp1 < rl_en) ? (sp1 + 1u) : rl_en;
  size_t target_len = (sp2 > target_st) ? (sp2 - target_st) : 0u;
  size_t qpos = target_len;
  for (size_t i = 0; i < target_len; i++) {
    if (acc.buf[target_st + i] == '?') { qpos = i; break; }
  }
  char* req_path = target_len > 0u ? tl_strdup_range(acc.buf + target_st, qpos) : tl_strdup_scoped("/");
  char* req_query = (qpos < target_len)
    ? tl_strdup_range(acc.buf + target_st + qpos + 1u, target_len - qpos - 1u)
    : tl_strdup_scoped("");
  size_t ver_st = (sp2 < rl_en) ? (sp2 + 1u) : rl_en;
  char* req_ver = (ver_st < rl_en)
    ? tl_strdup_range(acc.buf + ver_st, rl_en - ver_st)
    : tl_strdup_scoped("HTTP/1.1");

  void* req_headers = Map_new();
  size_t content_len = 0u;
  size_t pos = line_end + 1u;
  while (pos < hdr_end) {
    size_t nl = pos;
    while (nl < hdr_end && acc.buf[nl] != '\n') nl++;
    size_t colon = pos;
    while (colon < nl && acc.buf[colon] != ':') colon++;
    if (colon < nl) {
      size_t kst = pos, ken = colon;
      tl_trim_ascii_span(acc.buf, &kst, &ken);
      size_t vst = colon + 1u, ven = nl;
      tl_trim_ascii_span(acc.buf, &vst, &ven);
      char* lkey = tl_strdup_lower_range(acc.buf + kst, ken - kst);
      char* val = tl_strdup_range(acc.buf + vst, ven - vst);
      Map_set(req_headers, lkey, val);
      if (strcmp(lkey, "content-length") == 0) {
        long cl = atol(val);
        if (cl > 0) content_len = (size_t)cl;
      }
    }
    pos = nl + 1u;
  }

  size_t body_offset = hdr_end + sep_len;
  size_t have_body = (acc.len > body_offset) ? (acc.len - body_offset) : 0u;
  while (have_body < content_len) {
    ssize_t n = net_slot_read_once(sock, fd, tmp, sizeof(tmp));
    if (n <= 0) break;
    sb_reserve(&acc, (size_t)n);
    memcpy(acc.buf + acc.len, tmp, (size_t)n);
    acc.len += (size_t)n;
    acc.buf[acc.len] = '\0';
    have_body = acc.len - body_offset;
  }

  size_t take_body = have_body < content_len ? have_body : content_len;
  char* req_body = tl_strdup_range(acc.buf + body_offset, take_body);

  if (have_body > content_len) {
    size_t rem = have_body - content_len;
    char* extra = (char*)malloc(rem);
    if (!extra) abort();
    memcpy(extra, acc.buf + body_offset + content_len, rem);
    int h = (int)sock;
    if (h >= 1 && h <= TL_NET_MAX_SOCKETS) {
      TL_NET_LOCK();
      TLNetSlot* s = &g_net_slots[h - 1];
      if (s->in_use) {
        free(s->unread);
        s->unread = extra;
        s->unread_len = rem;
        s->unread_pos = 0u;
        extra = NULL;
      }
      TL_NET_UNLOCK();
    }
    free(extra);
  }

  free(acc.buf);
  net_set_error("");
  void* rec = _tl_record_new();
  _tl_record_set(rec, "method", req_method);
  _tl_record_set(rec, "path", req_path);
  _tl_record_set(rec, "query", req_query);
  _tl_record_set(rec, "version", req_ver);
  _tl_record_set(rec, "headers", req_headers);
  _tl_record_set(rec, "body", req_body);
  _tl_record_set(rec, "error", tl_strdup_scoped(""));
  return rec;
}

bool HTTP_writeResponse(double sock, double status, const char* body, const char* content_type) {
  bool is_listener = false;
  int fd = net_get_slot_fd(sock, &is_listener);
  if (fd < 0 || is_listener) {
    net_set_error("Invalid socket handle");
    return false;
  }
  int code = (int)status;
  if (code <= 0) code = 200;
  const char* b = body ? body : "";
  size_t blen = strlen(b);
  const char* ct = (content_type && content_type[0]) ? content_type : "text/plain; charset=utf-8";

  TLStrBuf sb = { NULL, 0u, 0u };
  char head_line[64];
  snprintf(head_line, sizeof(head_line), "HTTP/1.1 %d %s\r\nContent-Type: ", code, tl_http_reason(code));
  sb_push_str(&sb, head_line);
  sb_push_str(&sb, ct);
  char tail_hdrs[128];
  snprintf(tail_hdrs, sizeof(tail_hdrs), "\r\nContent-Length: %zu\r\nConnection: close\r\n\r\n", blen);
  sb_push_str(&sb, tail_hdrs);
  if (blen > 0u) {
    sb_reserve(&sb, blen);
    memcpy(sb.buf + sb.len, b, blen);
    sb.len += blen;
    sb.buf[sb.len] = '\0';
  }
  bool ok = net_write_all_fd(fd, sb.buf ? sb.buf : "", sb.len);
  free(sb.buf);
  if (!ok) return false;
  net_set_error("");
  return true;
}

#else

double Net_connect(const char* host, double port) {
  (void)host; (void)port;
  net_set_error("Raw TCP sockets are unavailable in WASI");
  return -1.0;
}
double Net_listen(double port) {
  (void)port;
  net_set_error("Raw TCP sockets are unavailable in WASI");
  return -1.0;
}
double Net_accept(double server_sock) {
  (void)server_sock;
  net_set_error("Raw TCP sockets are unavailable in WASI");
  return -1.0;
}
double Net_send(double sock, const char* data) {
  (void)sock; (void)data;
  net_set_error("Raw TCP sockets are unavailable in WASI");
  return -1.0;
}
char* Net_recv(double sock, double max_bytes) {
  (void)sock; (void)max_bytes;
  return tl_strdup_scoped("");
}
char* Net_recvAll(double sock, double max_bytes) {
  (void)sock; (void)max_bytes;
  return tl_strdup_scoped("");
}
void Net_close(double sock) {
  (void)sock;
}
double Net_localPort(double sock) {
  (void)sock;
  return -1.0;
}
bool Net_setTimeout(double sock, double ms) {
  (void)sock; (void)ms;
  return false;
}
char* Net_resolve(const char* host) {
  (void)host;
  return tl_strdup_scoped("");
}
char* Net_lastError(void) {
  return tl_strdup_scoped(net_get_error());
}
void* HTTP_get(const char* url) {
  (void)url;
  return tl_make_http_error_response("HTTP client is unavailable in WASI");
}
void* HTTP_post(const char* url, const char* body) {
  (void)url; (void)body;
  return tl_make_http_error_response("HTTP client is unavailable in WASI");
}
void* HTTP_request(const char* method, const char* url, void* headers, const char* body) {
  (void)method; (void)url; (void)headers; (void)body;
  return tl_make_http_error_response("HTTP client is unavailable in WASI");
}
void* HTTP_readRequest(double sock) {
  (void)sock;
  return tl_make_http_error_request("HTTP server is unavailable in WASI");
}
bool HTTP_writeResponse(double sock, double status, const char* body, const char* content_type) {
  (void)sock; (void)status; (void)body; (void)content_type;
  return false;
}

#endif /* !defined(__wasi__) */

/* ============================================================================
 * 11. Pluggable Async, Threading, Channel, Sync & Concurrent HTTP Runtime
 * ============================================================================ */

#define TL_PROMOTE_MEMO_MAX 128

typedef struct {
  const void* src[TL_PROMOTE_MEMO_MAX];
  void* dst[TL_PROMOTE_MEMO_MAX];
  size_t count;
} TLPromoteMemo;

static void* promote_memo_find(const TLPromoteMemo* memo, const void* p) {
  for (size_t i = 0; i < memo->count; i++) {
    if (memo->src[i] == p) return memo->dst[i];
  }
  return NULL;
}

static void promote_memo_add(TLPromoteMemo* memo, const void* src, void* dst) {
  if (memo->count < TL_PROMOTE_MEMO_MAX) {
    memo->src[memo->count] = src;
    memo->dst[memo->count] = dst;
    memo->count++;
  }
}

static char* tl_heap_strdup(const char* s) {
  if (!s) s = "";
  size_t n = strlen(s);
  char* out = (char*)malloc(n + 1u);
  if (!out) abort();
  memcpy(out, s, n + 1u);
  return out;
}

static void* promote_shared_impl(void* val, TLPromoteMemo* memo, int depth) {
  if (!val || depth > 48) return val;
  void* cached = promote_memo_find(memo, val);
  if (cached) return cached;

  bool in_frame = false;
  uint32_t cap = 0u;
  TLObjKind kind = obj_lookup_info(val, &in_frame, &cap);

  switch (kind) {
    case TL_OBJ_FUTURE:
    case TL_OBJ_THREAD:
    case TL_OBJ_CHANNEL:
    case TL_OBJ_MUTEX:
    case TL_OBJ_ATOMIC:
    case TL_OBJ_HTTP_SERVER:
      return val;

    case TL_OBJ_NONE:
      if (tl_ptr_in_current_arena(val)) {
        char* copy = tl_heap_strdup((const char*)val);
        promote_memo_add(memo, val, copy);
        return copy;
      }
      return val;

    case TL_OBJ_DOUBLE: {
      if (!in_frame) return val;
      TLBoxDouble* b = (TLBoxDouble*)calloc(1u, sizeof(TLBoxDouble));
      if (!b) abort();
      b->value = ((TLBoxDouble*)val)->value;
      obj_register(b, TL_OBJ_DOUBLE, false);
      promote_memo_add(memo, val, b);
      return b;
    }

    case TL_OBJ_BOOL: {
      if (!in_frame) return val;
      TLBoxBool* b = (TLBoxBool*)calloc(1u, sizeof(TLBoxBool));
      if (!b) abort();
      b->value = ((TLBoxBool*)val)->value;
      obj_register(b, TL_OBJ_BOOL, false);
      promote_memo_add(memo, val, b);
      return b;
    }

    case TL_OBJ_CELL: {
      TLCell* src = (TLCell*)val;
      TLCell* dst = src;
      if (in_frame) {
        dst = (TLCell*)calloc(1u, sizeof(TLCell));
        if (!dst) abort();
        obj_register(dst, TL_OBJ_CELL, false);
      }
      promote_memo_add(memo, val, dst);
      dst->val = promote_shared_impl(src->val, memo, depth + 1);
      return dst;
    }

    case TL_OBJ_ENV: {
      TLEnv* src = (TLEnv*)val;
      TLEnv* dst = src;
      if (in_frame) {
        dst = (TLEnv*)calloc(1u, sizeof(TLEnv));
        if (!dst) abort();
        dst->count = src->count;
        if (src->count > 0) {
          dst->slots = (void**)calloc((size_t)src->count, sizeof(void*));
          if (!dst->slots) abort();
        }
        obj_register(dst, TL_OBJ_ENV, false);
      } else if (src->slots && tl_ptr_in_current_arena(src->slots) && src->count > 0) {
        void** heap_slots = (void**)calloc((size_t)src->count, sizeof(void*));
        if (!heap_slots) abort();
        memcpy(heap_slots, src->slots, (size_t)src->count * sizeof(void*));
        src->slots = heap_slots;
      }
      promote_memo_add(memo, val, dst);
      if (src->slots && dst->slots) {
        for (int32_t i = 0; i < src->count; i++) {
          dst->slots[i] = promote_shared_impl(src->slots[i], memo, depth + 1);
        }
      }
      return dst;
    }

    case TL_OBJ_CLOSURE: {
      TLClosure* src = (TLClosure*)val;
      TLClosure* dst = src;
      if (in_frame) {
        dst = (TLClosure*)calloc(1u, sizeof(TLClosure));
        if (!dst) abort();
        *dst = *src;
        obj_register(dst, TL_OBJ_CLOSURE, false);
      }
      promote_memo_add(memo, val, dst);
      dst->env = promote_shared_impl(src->env, memo, depth + 1);
      return dst;
    }

    case TL_OBJ_RECORD: {
      TLRecord* src = (TLRecord*)val;
      TLRecord* dst = src;
      if (in_frame) {
        dst = (TLRecord*)calloc(1u, sizeof(TLRecord));
        if (!dst) abort();
        dst->in_frame = false;
        dst->len = src->len;
        dst->cap = src->len > TL_RECORD_INLINE_CAP ? src->len : TL_RECORD_INLINE_CAP;
        if (dst->cap <= TL_RECORD_INLINE_CAP) {
          dst->entries = dst->inline_entries;
        } else {
          dst->entries = (TLRecordEntry*)calloc(dst->cap, sizeof(TLRecordEntry));
          if (!dst->entries) abort();
        }
        obj_register(dst, TL_OBJ_RECORD, false);
        promote_memo_add(memo, val, dst);
        for (size_t i = 0; i < src->len; i++) {
          dst->entries[i].key = tl_heap_strdup(src->entries[i].key);
          dst->entries[i].val = promote_shared_impl(src->entries[i].val, memo, depth + 1);
        }
      } else {
        promote_memo_add(memo, val, dst);
        for (size_t i = 0; i < src->len; i++) {
          if (src->entries[i].key && tl_ptr_in_current_arena(src->entries[i].key)) {
            src->entries[i].key = tl_heap_strdup(src->entries[i].key);
          }
          src->entries[i].val = promote_shared_impl(src->entries[i].val, memo, depth + 1);
        }
      }
      return dst;
    }

    case TL_OBJ_ADT: {
      TLAdt* src = (TLAdt*)val;
      TLAdt* dst = src;
      if (in_frame) {
        dst = (TLAdt*)calloc(1u, sizeof(TLAdt));
        if (!dst) abort();
        dst->tag = src->tag;
        dst->arity = src->arity;
        dst->ctor_name = src->ctor_name;
        if (src->arity > 0) {
          dst->fields = (void**)calloc((size_t)src->arity, sizeof(void*));
          if (!dst->fields) abort();
        }
        obj_register(dst, TL_OBJ_ADT, false);
      } else if (src->fields && tl_ptr_in_current_arena(src->fields) && src->arity > 0) {
        void** hf = (void**)calloc((size_t)src->arity, sizeof(void*));
        if (!hf) abort();
        memcpy(hf, src->fields, (size_t)src->arity * sizeof(void*));
        src->fields = hf;
      }
      promote_memo_add(memo, val, dst);
      if (src->fields && dst->fields) {
        for (int32_t i = 0; i < src->arity; i++) {
          dst->fields[i] = promote_shared_impl(src->fields[i], memo, depth + 1);
        }
      }
      return dst;
    }

    case TL_OBJ_ARRAY: {
      TLArray* src = (TLArray*)val;
      TLArray* dst = src;
      if (in_frame) {
        dst = (TLArray*)calloc(1u, sizeof(TLArray));
        if (!dst) abort();
        int32_t n = src->len > 0 ? src->len : 0;
        uint32_t ncap = (uint32_t)(n > 0 ? n : 8);
        dst->len = n;
        dst->data = (void**)calloc(ncap, sizeof(void*));
        if (!dst->data) abort();
        obj_register_with_cap(dst, TL_OBJ_ARRAY, false, ncap);
      }
      promote_memo_add(memo, val, dst);
      int32_t n = src->len > 0 ? src->len : 0;
      if (src->data && dst->data) {
        for (int32_t i = 0; i < n; i++) {
          dst->data[i] = promote_shared_impl(src->data[i], memo, depth + 1);
        }
      }
      return dst;
    }

    case TL_OBJ_NUM_ARRAY: {
      TLNumArray* src = (TLNumArray*)val;
      if (!in_frame) return val;
      TLNumArray* dst = (TLNumArray*)calloc(1u, sizeof(TLNumArray));
      if (!dst) abort();
      int32_t n = src->len > 0 ? src->len : 0;
      uint32_t ncap = (uint32_t)(n > 0 ? n : 16);
      dst->len = n;
      dst->data = (double*)calloc(ncap, sizeof(double));
      if (!dst->data) abort();
      if (n > 0 && src->data) memcpy(dst->data, src->data, (size_t)n * sizeof(double));
      obj_register_with_cap(dst, TL_OBJ_NUM_ARRAY, false, ncap);
      promote_memo_add(memo, val, dst);
      return dst;
    }

    case TL_OBJ_MAP: {
      TLMap* m = (TLMap*)val;
      promote_memo_add(memo, val, val);
      for (size_t i = 0; i < m->entry_len; i++) {
        if (m->entries[i].alive) {
          m->entries[i].val = promote_shared_impl(m->entries[i].val, memo, depth + 1);
        }
      }
      return val;
    }

    case TL_OBJ_SET: {
      TLSet* s = (TLSet*)val;
      promote_memo_add(memo, val, val);
      if (s->inner) promote_shared_impl(s->inner, memo, depth + 1);
      return val;
    }
  }
  return val;
}

void* tl_runtime_promote_shared(void* val) {
  TLPromoteMemo memo;
  memo.count = 0u;
  return promote_shared_impl(val, &memo, 0);
}

/* --- Runtime Handle Structs --- */

typedef struct {
  bool done;
  void* value;
  void* fn;
  double sleep_ms;
  int kind; /* 0 = resolved/eager/fn, 1 = sleep, 2 = race, 3 = all */
  void* extra_arr;
#if TL_HAVE_PTHREADS
  pthread_mutex_t mu;
  pthread_cond_t cv;
  bool sync_init;
#endif
} TLFuture;

typedef struct {
  bool done;
  void* result; /* Result<T, string> */
  void* fn;
  double thread_num_id;
#if TL_HAVE_PTHREADS
  pthread_mutex_t mu;
  pthread_cond_t cv;
  pthread_t tid;
  bool has_thread;
  bool joined;
#endif
} TLThreadHandle;

typedef struct TLChanNode {
  void* val;
  struct TLChanNode* next;
} TLChanNode;

typedef struct {
  size_t capacity; /* 0 = unbounded */
  bool closed;
  size_t len;
  TLChanNode* head;
  TLChanNode* tail;
#if TL_HAVE_PTHREADS
  pthread_mutex_t mu;
  pthread_cond_t cv_not_empty;
  pthread_cond_t cv_not_full;
#endif
} TLChannel;

typedef struct {
  void* value;
#if TL_HAVE_PTHREADS
  pthread_mutex_t mu;
#endif
} TLMutex;

typedef struct {
  double value;
#if TL_HAVE_PTHREADS
  pthread_mutex_t mu;
#endif
} TLAtomic;

#if TL_HAVE_PTHREADS
typedef struct TLHttpHeaderKV {
  char* key;
  char* val;
} TLHttpHeaderKV;

typedef struct {
  char* method;
  char* url;
  TLHttpHeaderKV* headers;
  size_t header_count;
  char* body;
  TLFuture* fut;
} TLHttpFetchJob;

#define TL_HTTP_MAX_SERVERS 64

typedef struct {
  bool in_use;
  int id;
  int listen_fd;
  int wake_fds[2];
  int port;
  void* handler;
  volatile int stop_flag;
  pthread_t accept_thread;
  bool has_thread;
} TLHttpServerSlot;

typedef struct {
  int conn_fd;
  void* handler;
} TLHttpConnJob;

static TLHttpServerSlot g_http_servers[TL_HTTP_MAX_SERVERS];
static pthread_mutex_t g_http_srv_mutex = PTHREAD_MUTEX_INITIALIZER;
static int g_next_http_server_id = 1;
static double g_next_thread_num_id = 2.0;
static TL_THREAD_LOCAL double tls_thread_num_id = 0.0;
#endif

static void* make_http_server_response(double status, const char* body, const char* content_type) {
  void* rec = _tl_record_new();
  _tl_record_set(rec, "status", _tl_box_double(status > 0.0 ? status : 200.0));
  _tl_record_set(rec, "body", tl_strdup_scoped(body ? body : ""));
  _tl_record_set(rec, "contentType", tl_strdup_scoped(
    (content_type && content_type[0]) ? content_type : "text/plain; charset=utf-8"
  ));
  return rec;
}

static void* make_http_server_handle_record(int id, int port) {
  void* rec = _tl_record_new();
  _tl_record_set(rec, "id", _tl_box_double((double)id));
  _tl_record_set(rec, "port", _tl_box_double((double)port));
  return rec;
}

/* --- Cooperative Fallback Runtime Implementation --- */

static TLFuture* alloc_future_common(int kind, bool init_sync) {
  TLFuture* f = (TLFuture*)calloc(1u, sizeof(TLFuture));
  if (!f) abort();
  f->kind = kind;
#if TL_HAVE_PTHREADS
  if (init_sync) {
    pthread_mutex_init(&f->mu, NULL);
    pthread_cond_init(&f->cv, NULL);
    f->sync_init = true;
  }
#else
  (void)init_sync;
#endif
  obj_register(f, TL_OBJ_FUTURE, false);
  return f;
}

static void* coop_async_resolve(void* val) {
  TLFuture* f = alloc_future_common(0, false);
  f->done = true;
  f->value = tl_runtime_promote_shared(val);
  return f;
}

static void* coop_async_spawn(void* fn) {
  void* res = fn ? invoke_closure_vec(fn, 0, NULL) : NULL;
  return coop_async_resolve(res);
}

static void* coop_async_await(void* fut_ptr) {
  if (!fut_ptr || obj_kind_of(fut_ptr) != TL_OBJ_FUTURE) return fut_ptr;
  TLFuture* f = (TLFuture*)fut_ptr;
  if (!f->done) {
    if (f->kind == 1 && f->sleep_ms > 0.0) {
      OS_sleep(f->sleep_ms);
    } else if (f->fn) {
      f->value = tl_runtime_promote_shared(invoke_closure_vec(f->fn, 0, NULL));
    }
    f->done = true;
  }
  return f->value;
}

static void* coop_async_all(void* futures) {
  size_t n = array_len_u(futures);
  TLArray* out = array_alloc(n);
  for (size_t i = 0; i < n; i++) {
    out->data[i] = Async_await(array_get_idx(futures, i));
  }
  return coop_async_resolve(out);
}

static void* coop_async_race(void* futures) {
  size_t n = array_len_u(futures);
  if (n == 0u) return coop_async_resolve(NULL);
  return coop_async_resolve(Async_await(array_get_idx(futures, 0u)));
}

static void* coop_async_sleep(double ms) {
  OS_sleep(ms);
  return coop_async_resolve(NULL);
}

static void* coop_async_yield_now(void) {
  return coop_async_resolve(NULL);
}

static void* coop_thread_spawn(void* fn) {
  TLThreadHandle* h = (TLThreadHandle*)calloc(1u, sizeof(TLThreadHandle));
  if (!h) abort();
  void* res = fn ? invoke_closure_vec(fn, 0, NULL) : NULL;
  h->done = true;
  h->result = Result_Ok(tl_runtime_promote_shared(res));
  obj_register(h, TL_OBJ_THREAD, false);
  return h;
}

static void* coop_thread_join(void* handle) {
  if (!handle || obj_kind_of(handle) != TL_OBJ_THREAD) {
    return Result_Err(tl_strdup_scoped("Invalid ThreadHandle"));
  }
  TLThreadHandle* h = (TLThreadHandle*)handle;
  return h->result ? h->result : Result_Ok(NULL);
}

static double coop_thread_cpu_count(void) { return 1.0; }
static double coop_thread_current_id(void) { return 1.0; }
static void coop_thread_yield_now(void) {}

static void* coop_chan_new_cap(size_t cap) {
  TLChannel* ch = (TLChannel*)calloc(1u, sizeof(TLChannel));
  if (!ch) abort();
  ch->capacity = cap;
#if TL_HAVE_PTHREADS
  pthread_mutex_init(&ch->mu, NULL);
  pthread_cond_init(&ch->cv_not_empty, NULL);
  pthread_cond_init(&ch->cv_not_full, NULL);
#endif
  obj_register(ch, TL_OBJ_CHANNEL, false);
  return ch;
}

static void* coop_channel_unbounded(void) { return coop_chan_new_cap(0u); }
static void* coop_channel_bounded(double cap) {
  size_t c = cap >= 1.0 ? (size_t)cap : 1u;
  return coop_chan_new_cap(c);
}

static bool coop_channel_send(void* ch_ptr, void* val) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return false;
  TLChannel* ch = (TLChannel*)ch_ptr;
  if (ch->closed) return false;
  if (ch->capacity > 0u && ch->len >= ch->capacity) return false;
  TLChanNode* node = (TLChanNode*)malloc(sizeof(TLChanNode));
  if (!node) abort();
  node->val = tl_runtime_promote_shared(val);
  node->next = NULL;
  if (ch->tail) ch->tail->next = node;
  else ch->head = node;
  ch->tail = node;
  ch->len++;
  return true;
}

static void* coop_channel_try_recv(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return Option_None();
  TLChannel* ch = (TLChannel*)ch_ptr;
  if (!ch->head) return Option_None();
  TLChanNode* node = ch->head;
  ch->head = node->next;
  if (!ch->head) ch->tail = NULL;
  ch->len--;
  void* val = node->val;
  free(node);
  return Option_Some(val);
}

static void* coop_channel_recv(void* ch_ptr) {
  return coop_channel_try_recv(ch_ptr);
}

static void coop_channel_close(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return;
  ((TLChannel*)ch_ptr)->closed = true;
}

static bool coop_channel_is_closed(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return true;
  return ((TLChannel*)ch_ptr)->closed;
}

static double coop_channel_len(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return 0.0;
  return (double)((TLChannel*)ch_ptr)->len;
}

static void* coop_sync_new_mutex(void* initial) {
  TLMutex* m = (TLMutex*)calloc(1u, sizeof(TLMutex));
  if (!m) abort();
  m->value = tl_runtime_promote_shared(initial);
#if TL_HAVE_PTHREADS
  pthread_mutex_init(&m->mu, NULL);
#endif
  obj_register(m, TL_OBJ_MUTEX, false);
  return m;
}

static void* coop_sync_with_lock(void* m_ptr, void* fn) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX || !fn) return NULL;
  TLMutex* m = (TLMutex*)m_ptr;
  void* argv[1] = { m->value };
  return invoke_closure_vec(fn, 1, argv);
}

static void* coop_sync_mutex_get(void* m_ptr) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX) return NULL;
  return ((TLMutex*)m_ptr)->value;
}

static void coop_sync_mutex_set(void* m_ptr, void* val) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX) return;
  ((TLMutex*)m_ptr)->value = tl_runtime_promote_shared(val);
}

static void* coop_sync_mutex_update(void* m_ptr, void* fn) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX || !fn) return NULL;
  TLMutex* m = (TLMutex*)m_ptr;
  void* argv[1] = { m->value };
  void* next = tl_runtime_promote_shared(invoke_closure_vec(fn, 1, argv));
  m->value = next;
  return next;
}

static void* coop_sync_new_atomic(double initial) {
  TLAtomic* a = (TLAtomic*)calloc(1u, sizeof(TLAtomic));
  if (!a) abort();
  a->value = initial;
#if TL_HAVE_PTHREADS
  pthread_mutex_init(&a->mu, NULL);
#endif
  obj_register(a, TL_OBJ_ATOMIC, false);
  return a;
}

static double coop_sync_atomic_load(void* a_ptr) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return 0.0;
  return ((TLAtomic*)a_ptr)->value;
}

static void coop_sync_atomic_store(void* a_ptr, double val) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return;
  ((TLAtomic*)a_ptr)->value = val;
}

static double coop_sync_atomic_add(void* a_ptr, double delta) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return 0.0;
  TLAtomic* a = (TLAtomic*)a_ptr;
  a->value += delta;
  return a->value;
}

static bool coop_sync_atomic_cas(void* a_ptr, double expected, double desired) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return false;
  TLAtomic* a = (TLAtomic*)a_ptr;
  if (a->value == expected) {
    a->value = desired;
    return true;
  }
  return false;
}

static void* coop_http_fetch(const char* method, const char* url, void* headers, const char* body) {
  return coop_async_resolve(HTTP_request(method, url, headers, body));
}

static void* coop_http_serve_start(double port, void* handler) {
  (void)port; (void)handler;
  return make_http_server_handle_record(0, 0);
}

static void coop_http_serve(double port, void* handler) {
  (void)port; (void)handler;
}

static void coop_http_stop_server(void* server) {
  (void)server;
}

static double coop_http_server_port(void* server) {
  if (!server) return 0.0;
  void* pv = _tl_record_get(server, "port");
  return pv ? _tl_unbox_double(pv) : 0.0;
}

static const TLRuntimeVTable g_tl_runtime_coop_vtable = {
  TL_RUNTIME_ABI_VERSION,
  "cooperative",
  coop_async_spawn,
  coop_async_resolve,
  coop_async_await,
  coop_async_await,
  coop_async_all,
  coop_async_race,
  coop_async_sleep,
  coop_async_yield_now,
  coop_thread_spawn,
  coop_thread_join,
  coop_thread_cpu_count,
  coop_thread_current_id,
  coop_thread_yield_now,
  coop_channel_unbounded,
  coop_channel_bounded,
  coop_channel_send,
  coop_channel_recv,
  coop_channel_try_recv,
  coop_channel_close,
  coop_channel_is_closed,
  coop_channel_len,
  coop_sync_new_mutex,
  coop_sync_with_lock,
  coop_sync_mutex_get,
  coop_sync_mutex_set,
  coop_sync_mutex_update,
  coop_sync_new_atomic,
  coop_sync_atomic_load,
  coop_sync_atomic_store,
  coop_sync_atomic_add,
  coop_sync_atomic_cas,
  coop_http_fetch,
  coop_http_serve_start,
  coop_http_serve,
  coop_http_stop_server,
  coop_http_server_port
};

#if TL_HAVE_PTHREADS

/* --- Pthreads + Poll Reactor Default Native Runtime --- */

static double pthreads_assign_thread_id(void) {
  pthread_mutex_lock(&g_runtime_mutex);
  double id = g_next_thread_num_id;
  g_next_thread_num_id += 1.0;
  pthread_mutex_unlock(&g_runtime_mutex);
  return id;
}

static void* tl_future_worker_entry(void* arg) {
  TLFuture* f = (TLFuture*)arg;
  tls_thread_num_id = pthreads_assign_thread_id();
  void* res = NULL;
  if (f->kind == 1) {
    OS_sleep(f->sleep_ms);
    res = NULL;
  } else if (f->kind == 3) {
    size_t n = array_len_u(f->extra_arr);
    TLArray* out = array_alloc(n);
    for (size_t i = 0; i < n; i++) {
      out->data[i] = Async_await(array_get_idx(f->extra_arr, i));
    }
    res = tl_runtime_promote_shared(out);
  } else if (f->fn) {
    res = tl_runtime_promote_shared(invoke_closure_vec(f->fn, 0, NULL));
  }
  pthread_mutex_lock(&f->mu);
  f->value = res;
  f->done = true;
  pthread_cond_broadcast(&f->cv);
  pthread_mutex_unlock(&f->mu);
  tl_thread_arena_cleanup();
  return NULL;
}

static void* pthreads_async_spawn(void* fn) {
  TLFuture* f = alloc_future_common(0, true);
  f->fn = tl_runtime_promote_shared(fn);
  pthread_t tid;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  int rc = pthread_create(&tid, &attr, tl_future_worker_entry, f);
  pthread_attr_destroy(&attr);
  if (rc != 0) {
    f->value = f->fn ? tl_runtime_promote_shared(invoke_closure_vec(f->fn, 0, NULL)) : NULL;
    f->done = true;
  }
  return f;
}

static void* pthreads_async_sleep(double ms) {
  if (ms <= 0.0 || isnan(ms)) {
    return coop_async_resolve(NULL);
  }
  TLFuture* f = alloc_future_common(1, true);
  f->sleep_ms = ms;
  pthread_t tid;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  int rc = pthread_create(&tid, &attr, tl_future_worker_entry, f);
  pthread_attr_destroy(&attr);
  if (rc != 0) {
    OS_sleep(ms);
    f->done = true;
  }
  return f;
}

static void* pthreads_async_yield_now(void) {
  sched_yield();
  return coop_async_resolve(NULL);
}

static void* pthreads_async_await(void* fut_ptr) {
  if (!fut_ptr || obj_kind_of(fut_ptr) != TL_OBJ_FUTURE) return fut_ptr;
  TLFuture* f = (TLFuture*)fut_ptr;
  if (f->sync_init) {
    pthread_mutex_lock(&f->mu);
    while (!f->done) {
      pthread_cond_wait(&f->cv, &f->mu);
    }
    void* val = f->value;
    pthread_mutex_unlock(&f->mu);
    return val;
  }
  return f->value;
}

static void* pthreads_async_all(void* futures) {
  TLFuture* f = alloc_future_common(3, true);
  f->extra_arr = tl_runtime_promote_shared(futures);
  pthread_t tid;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  int rc = pthread_create(&tid, &attr, tl_future_worker_entry, f);
  pthread_attr_destroy(&attr);
  if (rc != 0) {
    size_t n = array_len_u(f->extra_arr);
    TLArray* out = array_alloc(n);
    for (size_t i = 0; i < n; i++) {
      out->data[i] = Async_await(array_get_idx(f->extra_arr, i));
    }
    f->value = tl_runtime_promote_shared(out);
    f->done = true;
  }
  return f;
}

static void* pthreads_async_race(void* futures) {
  size_t n = array_len_u(futures);
  if (n == 0u) return coop_async_resolve(NULL);
  for (;;) {
    for (size_t i = 0; i < n; i++) {
      void* item = array_get_idx(futures, i);
      if (!item || obj_kind_of(item) != TL_OBJ_FUTURE) {
        return coop_async_resolve(item);
      }
      TLFuture* f = (TLFuture*)item;
      if (f->sync_init) {
        pthread_mutex_lock(&f->mu);
        bool is_done = f->done;
        void* val = f->value;
        pthread_mutex_unlock(&f->mu);
        if (is_done) return coop_async_resolve(val);
      } else if (f->done) {
        return coop_async_resolve(f->value);
      }
    }
    OS_sleep(1.0);
  }
}

static void* tl_os_thread_entry(void* arg) {
  TLThreadHandle* h = (TLThreadHandle*)arg;
  tls_thread_num_id = h->thread_num_id;
  void* raw = h->fn ? invoke_closure_vec(h->fn, 0, NULL) : NULL;
  void* promoted = tl_runtime_promote_shared(raw);
  void* res = Result_Ok(promoted);
  pthread_mutex_lock(&h->mu);
  h->result = tl_runtime_promote_shared(res);
  h->done = true;
  pthread_cond_broadcast(&h->cv);
  pthread_mutex_unlock(&h->mu);
  tl_thread_arena_cleanup();
  return NULL;
}

static void* pthreads_thread_spawn(void* fn) {
  TLThreadHandle* h = (TLThreadHandle*)calloc(1u, sizeof(TLThreadHandle));
  if (!h) abort();
  pthread_mutex_init(&h->mu, NULL);
  pthread_cond_init(&h->cv, NULL);
  h->fn = tl_runtime_promote_shared(fn);
  h->thread_num_id = pthreads_assign_thread_id();
  obj_register(h, TL_OBJ_THREAD, false);
  if (pthread_create(&h->tid, NULL, tl_os_thread_entry, h) == 0) {
    h->has_thread = true;
  } else {
    void* raw = h->fn ? invoke_closure_vec(h->fn, 0, NULL) : NULL;
    h->result = tl_runtime_promote_shared(Result_Ok(tl_runtime_promote_shared(raw)));
    h->done = true;
  }
  return h;
}

static void* pthreads_thread_join(void* handle) {
  if (!handle || obj_kind_of(handle) != TL_OBJ_THREAD) {
    return Result_Err(tl_strdup_scoped("Invalid ThreadHandle"));
  }
  TLThreadHandle* h = (TLThreadHandle*)handle;
  if (h->has_thread && !h->joined) {
    pthread_join(h->tid, NULL);
    h->joined = true;
  }
  pthread_mutex_lock(&h->mu);
  while (!h->done) {
    pthread_cond_wait(&h->cv, &h->mu);
  }
  void* res = h->result ? h->result : Result_Ok(NULL);
  pthread_mutex_unlock(&h->mu);
  return res;
}

static double pthreads_thread_cpu_count(void) {
  long n = sysconf(_SC_NPROCESSORS_ONLN);
  return n > 0 ? (double)n : 1.0;
}

static double pthreads_thread_current_id(void) {
  if (tls_thread_num_id <= 0.0) tls_thread_num_id = 1.0;
  return tls_thread_num_id;
}

static void pthreads_thread_yield_now(void) {
  sched_yield();
}

static bool pthreads_channel_send(void* ch_ptr, void* val) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return false;
  TLChannel* ch = (TLChannel*)ch_ptr;
  void* promoted = tl_runtime_promote_shared(val);
  pthread_mutex_lock(&ch->mu);
  while (ch->capacity > 0u && ch->len >= ch->capacity && !ch->closed) {
    pthread_cond_wait(&ch->cv_not_full, &ch->mu);
  }
  if (ch->closed) {
    pthread_mutex_unlock(&ch->mu);
    return false;
  }
  TLChanNode* node = (TLChanNode*)malloc(sizeof(TLChanNode));
  if (!node) abort();
  node->val = promoted;
  node->next = NULL;
  if (ch->tail) ch->tail->next = node;
  else ch->head = node;
  ch->tail = node;
  ch->len++;
  pthread_cond_signal(&ch->cv_not_empty);
  pthread_mutex_unlock(&ch->mu);
  return true;
}

static void* pthreads_channel_recv(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return Option_None();
  TLChannel* ch = (TLChannel*)ch_ptr;
  pthread_mutex_lock(&ch->mu);
  while (!ch->head && !ch->closed) {
    pthread_cond_wait(&ch->cv_not_empty, &ch->mu);
  }
  if (!ch->head) {
    pthread_mutex_unlock(&ch->mu);
    return Option_None();
  }
  TLChanNode* node = ch->head;
  ch->head = node->next;
  if (!ch->head) ch->tail = NULL;
  ch->len--;
  void* val = node->val;
  free(node);
  pthread_cond_signal(&ch->cv_not_full);
  pthread_mutex_unlock(&ch->mu);
  return Option_Some(val);
}

static void* pthreads_channel_try_recv(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return Option_None();
  TLChannel* ch = (TLChannel*)ch_ptr;
  pthread_mutex_lock(&ch->mu);
  if (!ch->head) {
    pthread_mutex_unlock(&ch->mu);
    return Option_None();
  }
  TLChanNode* node = ch->head;
  ch->head = node->next;
  if (!ch->head) ch->tail = NULL;
  ch->len--;
  void* val = node->val;
  free(node);
  pthread_cond_signal(&ch->cv_not_full);
  pthread_mutex_unlock(&ch->mu);
  return Option_Some(val);
}

static void pthreads_channel_close(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return;
  TLChannel* ch = (TLChannel*)ch_ptr;
  pthread_mutex_lock(&ch->mu);
  ch->closed = true;
  pthread_cond_broadcast(&ch->cv_not_empty);
  pthread_cond_broadcast(&ch->cv_not_full);
  pthread_mutex_unlock(&ch->mu);
}

static bool pthreads_channel_is_closed(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return true;
  TLChannel* ch = (TLChannel*)ch_ptr;
  pthread_mutex_lock(&ch->mu);
  bool c = ch->closed;
  pthread_mutex_unlock(&ch->mu);
  return c;
}

static double pthreads_channel_len(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return 0.0;
  TLChannel* ch = (TLChannel*)ch_ptr;
  pthread_mutex_lock(&ch->mu);
  double n = (double)ch->len;
  pthread_mutex_unlock(&ch->mu);
  return n;
}

static void* pthreads_sync_with_lock(void* m_ptr, void* fn) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX || !fn) return NULL;
  TLMutex* m = (TLMutex*)m_ptr;
  pthread_mutex_lock(&m->mu);
  void* argv[1] = { m->value };
  void* out = invoke_closure_vec(fn, 1, argv);
  pthread_mutex_unlock(&m->mu);
  return out;
}

static void* pthreads_sync_mutex_get(void* m_ptr) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX) return NULL;
  TLMutex* m = (TLMutex*)m_ptr;
  pthread_mutex_lock(&m->mu);
  void* v = m->value;
  pthread_mutex_unlock(&m->mu);
  return v;
}

static void pthreads_sync_mutex_set(void* m_ptr, void* val) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX) return;
  void* promoted = tl_runtime_promote_shared(val);
  TLMutex* m = (TLMutex*)m_ptr;
  pthread_mutex_lock(&m->mu);
  m->value = promoted;
  pthread_mutex_unlock(&m->mu);
}

static void* pthreads_sync_mutex_update(void* m_ptr, void* fn) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX || !fn) return NULL;
  TLMutex* m = (TLMutex*)m_ptr;
  pthread_mutex_lock(&m->mu);
  void* argv[1] = { m->value };
  void* next = tl_runtime_promote_shared(invoke_closure_vec(fn, 1, argv));
  m->value = next;
  pthread_mutex_unlock(&m->mu);
  return next;
}

static double pthreads_sync_atomic_load(void* a_ptr) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return 0.0;
  TLAtomic* a = (TLAtomic*)a_ptr;
  pthread_mutex_lock(&a->mu);
  double v = a->value;
  pthread_mutex_unlock(&a->mu);
  return v;
}

static void pthreads_sync_atomic_store(void* a_ptr, double val) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return;
  TLAtomic* a = (TLAtomic*)a_ptr;
  pthread_mutex_lock(&a->mu);
  a->value = val;
  pthread_mutex_unlock(&a->mu);
}

static double pthreads_sync_atomic_add(void* a_ptr, double delta) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return 0.0;
  TLAtomic* a = (TLAtomic*)a_ptr;
  pthread_mutex_lock(&a->mu);
  a->value += delta;
  double v = a->value;
  pthread_mutex_unlock(&a->mu);
  return v;
}

static bool pthreads_sync_atomic_cas(void* a_ptr, double expected, double desired) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return false;
  TLAtomic* a = (TLAtomic*)a_ptr;
  pthread_mutex_lock(&a->mu);
  bool ok = false;
  if (a->value == expected) {
    a->value = desired;
    ok = true;
  }
  pthread_mutex_unlock(&a->mu);
  return ok;
}

static void* tl_http_fetch_worker(void* arg) {
  TLHttpFetchJob* job = (TLHttpFetchJob*)arg;
  tls_thread_num_id = pthreads_assign_thread_id();
  void* hdr_map = Map_new();
  for (size_t i = 0; i < job->header_count; i++) {
    Map_set(hdr_map, job->headers[i].key, job->headers[i].val);
  }
  void* raw_resp = HTTP_request(job->method, job->url, hdr_map, job->body);
  void* promoted = tl_runtime_promote_shared(raw_resp);

  TLFuture* f = job->fut;
  pthread_mutex_lock(&f->mu);
  f->value = promoted;
  f->done = true;
  pthread_cond_broadcast(&f->cv);
  pthread_mutex_unlock(&f->mu);

  for (size_t i = 0; i < job->header_count; i++) {
    free(job->headers[i].key);
    free(job->headers[i].val);
  }
  free(job->headers);
  free(job->method);
  free(job->url);
  free(job->body);
  free(job);
  tl_thread_arena_cleanup();
  return NULL;
}

static void* pthreads_http_fetch(const char* method, const char* url, void* headers, const char* body) {
  TLFuture* f = alloc_future_common(0, true);
  TLHttpFetchJob* job = (TLHttpFetchJob*)calloc(1u, sizeof(TLHttpFetchJob));
  if (!job) abort();
  job->method = tl_heap_strdup(method && method[0] ? method : "GET");
  job->url = tl_heap_strdup(url ? url : "");
  job->body = tl_heap_strdup(body ? body : "");
  job->fut = f;

  if (headers && obj_kind_of(headers) == TL_OBJ_MAP) {
    TLMap* hm = (TLMap*)headers;
    size_t count = hm->live_count;
    if (count > 0u) {
      job->headers = (TLHttpHeaderKV*)calloc(count, sizeof(TLHttpHeaderKV));
      if (!job->headers) abort();
      size_t pos = 0u;
      for (size_t i = 0; i < hm->entry_len && pos < count; i++) {
        if (!hm->entries[i].alive || !hm->entries[i].key) continue;
        job->headers[pos].key = tl_heap_strdup(hm->entries[i].key);
        job->headers[pos].val = tl_heap_strdup(hm->entries[i].val ? _tl_any_to_string(hm->entries[i].val) : "");
        pos++;
      }
      job->header_count = pos;
    }
  }

  pthread_t tid;
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  int rc = pthread_create(&tid, &attr, tl_http_fetch_worker, job);
  pthread_attr_destroy(&attr);
  if (rc != 0) {
    void* resp = HTTP_request(job->method, job->url, headers, job->body);
    f->value = tl_runtime_promote_shared(resp);
    f->done = true;
    for (size_t i = 0; i < job->header_count; i++) {
      free(job->headers[i].key);
      free(job->headers[i].val);
    }
    free(job->headers);
    free(job->method);
    free(job->url);
    free(job->body);
    free(job);
  }
  return f;
}

static void* tl_http_conn_worker(void* arg) {
  TLHttpConnJob* job = (TLHttpConnJob*)arg;
  tls_thread_num_id = pthreads_assign_thread_id();
  int cfd = job->conn_fd;
  void* handler = job->handler;
  free(job);

  int sock_handle = net_alloc_slot(cfd, false);
  if (sock_handle < 0) {
    close(cfd);
    tl_thread_arena_cleanup();
    return NULL;
  }

  void* req = HTTP_readRequest((double)sock_handle);
  void* err_val = _tl_record_get(req, "error");
  const char* err_str = err_val ? (const char*)err_val : "";
  if (err_str[0] == '\0' && handler) {
    void* argv[1] = { req };
    void* res = invoke_closure_vec(handler, 1, argv);
    double status = 200.0;
    const char* rbody = "";
    const char* rct = "text/plain; charset=utf-8";
    if (res && obj_kind_of(res) == TL_OBJ_RECORD) {
      void* sv = _tl_record_get(res, "status");
      void* bv = _tl_record_get(res, "body");
      void* cv = _tl_record_get(res, "contentType");
      if (sv) status = _tl_unbox_double(sv);
      if (bv) rbody = _tl_any_to_string(bv);
      if (cv) rct = _tl_any_to_string(cv);
    }
    HTTP_writeResponse((double)sock_handle, status, rbody, rct);
  }
  Net_close((double)sock_handle);
  tl_thread_arena_cleanup();
  return NULL;
}

static void tl_http_run_accept_loop(TLHttpServerSlot* srv) {
  struct pollfd pfds[2];
  for (;;) {
    if (srv->stop_flag) break;
    pfds[0].fd = srv->listen_fd;
    pfds[0].events = POLLIN;
    pfds[0].revents = 0;
    pfds[1].fd = srv->wake_fds[0];
    pfds[1].events = POLLIN;
    pfds[1].revents = 0;

    int rc = poll(pfds, 2, -1);
    if (rc < 0) {
      if (errno == EINTR) continue;
      break;
    }
    if (srv->stop_flag || (pfds[1].revents & POLLIN)) break;
    if (pfds[0].revents & POLLIN) {
      for (;;) {
        struct sockaddr_storage ca;
        socklen_t calen = sizeof(ca);
        int cfd = accept(srv->listen_fd, (struct sockaddr*)&ca, &calen);
        if (cfd < 0) {
          if (errno == EINTR) continue;
          break;
        }
        TLHttpConnJob* job = (TLHttpConnJob*)malloc(sizeof(TLHttpConnJob));
        if (!job) {
          close(cfd);
          break;
        }
        job->conn_fd = cfd;
        job->handler = srv->handler;
        pthread_t tid;
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
        int trc = pthread_create(&tid, &attr, tl_http_conn_worker, job);
        pthread_attr_destroy(&attr);
        if (trc != 0) {
          tl_http_conn_worker(job);
        }
      }
    }
  }
}

static void* tl_http_accept_thread_entry(void* arg) {
  TLHttpServerSlot* srv = (TLHttpServerSlot*)arg;
  tls_thread_num_id = pthreads_assign_thread_id();
  tl_http_run_accept_loop(srv);
  tl_thread_arena_cleanup();
  return NULL;
}

static TLHttpServerSlot* tl_http_bind_server(double port, void* handler) {
  int p = (int)port;
  if (p < 0 || p > 65535) {
    net_set_error("Invalid HTTP server port");
    return NULL;
  }
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) {
    net_set_error(strerror(errno));
    return NULL;
  }
  int yes = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

  struct sockaddr_in addr;
  memset(&addr, 0, sizeof(addr));
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_ANY);
  addr.sin_port = htons((uint16_t)p);

  if (bind(fd, (struct sockaddr*)&addr, sizeof(addr)) != 0 ||
      listen(fd, 128) != 0) {
    net_set_error(strerror(errno));
    close(fd);
    return NULL;
  }
  int flags = fcntl(fd, F_GETFL, 0);
  if (flags >= 0) fcntl(fd, F_SETFL, flags | O_NONBLOCK);

  struct sockaddr_in bound;
  socklen_t blen = sizeof(bound);
  int actual_port = p;
  if (getsockname(fd, (struct sockaddr*)&bound, &blen) == 0) {
    actual_port = (int)ntohs(bound.sin_port);
  }

  int wpipes[2] = { -1, -1 };
  if (pipe(wpipes) != 0) {
    net_set_error(strerror(errno));
    close(fd);
    return NULL;
  }
  void* promoted_handler = tl_runtime_promote_shared(handler);

  pthread_mutex_lock(&g_http_srv_mutex);
  TLHttpServerSlot* slot = NULL;
  for (int i = 0; i < TL_HTTP_MAX_SERVERS; i++) {
    if (!g_http_servers[i].in_use) {
      slot = &g_http_servers[i];
      memset(slot, 0, sizeof(*slot));
      slot->in_use = true;
      slot->id = g_next_http_server_id++;
      slot->listen_fd = fd;
      slot->wake_fds[0] = wpipes[0];
      slot->wake_fds[1] = wpipes[1];
      slot->port = actual_port;
      slot->handler = promoted_handler;
      slot->stop_flag = 0;
      break;
    }
  }
  pthread_mutex_unlock(&g_http_srv_mutex);

  if (!slot) {
    close(wpipes[0]);
    close(wpipes[1]);
    close(fd);
    net_set_error("HTTP server table full");
    return NULL;
  }
  return slot;
}

static void* pthreads_http_serve_start(double port, void* handler) {
  TLHttpServerSlot* slot = tl_http_bind_server(port, handler);
  if (!slot) return make_http_server_handle_record(0, 0);
  if (pthread_create(&slot->accept_thread, NULL, tl_http_accept_thread_entry, slot) == 0) {
    slot->has_thread = true;
  }
  return make_http_server_handle_record(slot->id, slot->port);
}

static void pthreads_http_serve(double port, void* handler) {
  TLHttpServerSlot* slot = tl_http_bind_server(port, handler);
  if (!slot) return;
  tl_http_run_accept_loop(slot);
  pthread_mutex_lock(&g_http_srv_mutex);
  int fd = slot->listen_fd;
  int w0 = slot->wake_fds[0];
  int w1 = slot->wake_fds[1];
  slot->in_use = false;
  pthread_mutex_unlock(&g_http_srv_mutex);
  if (fd >= 0) close(fd);
  if (w0 >= 0) close(w0);
  if (w1 >= 0) close(w1);
}

static void pthreads_http_stop_server(void* server) {
  if (!server) return;
  void* idv = _tl_record_get(server, "id");
  int sid = idv ? (int)_tl_unbox_double(idv) : 0;
  if (sid <= 0) return;

  pthread_t tid = 0;
  bool join_it = false;
  int lfd = -1;
  int w0 = -1;
  int w1 = -1;

  pthread_mutex_lock(&g_http_srv_mutex);
  TLHttpServerSlot* slot = NULL;
  for (int i = 0; i < TL_HTTP_MAX_SERVERS; i++) {
    if (g_http_servers[i].in_use && g_http_servers[i].id == sid) {
      slot = &g_http_servers[i];
      break;
    }
  }
  if (slot) {
    slot->stop_flag = 1;
    if (slot->wake_fds[1] >= 0) {
      char sig = 1;
      ssize_t unused_wr = write(slot->wake_fds[1], &sig, 1);
      (void)unused_wr;
    }
    if (slot->has_thread) {
      tid = slot->accept_thread;
      join_it = true;
      slot->has_thread = false;
    }
  }
  pthread_mutex_unlock(&g_http_srv_mutex);

  if (join_it) {
    pthread_join(tid, NULL);
  }

  pthread_mutex_lock(&g_http_srv_mutex);
  if (slot && slot->in_use && slot->id == sid) {
    lfd = slot->listen_fd;
    w0 = slot->wake_fds[0];
    w1 = slot->wake_fds[1];
    slot->in_use = false;
  }
  pthread_mutex_unlock(&g_http_srv_mutex);

  if (lfd >= 0) close(lfd);
  if (w0 >= 0) close(w0);
  if (w1 >= 0) close(w1);
}

static const TLRuntimeVTable g_tl_runtime_pthreads_vtable = {
  TL_RUNTIME_ABI_VERSION,
  "pthreads",
  pthreads_async_spawn,
  coop_async_resolve,
  pthreads_async_await,
  pthreads_async_await,
  pthreads_async_all,
  pthreads_async_race,
  pthreads_async_sleep,
  pthreads_async_yield_now,
  pthreads_thread_spawn,
  pthreads_thread_join,
  pthreads_thread_cpu_count,
  pthreads_thread_current_id,
  pthreads_thread_yield_now,
  coop_channel_unbounded,
  coop_channel_bounded,
  pthreads_channel_send,
  pthreads_channel_recv,
  pthreads_channel_try_recv,
  pthreads_channel_close,
  pthreads_channel_is_closed,
  pthreads_channel_len,
  coop_sync_new_mutex,
  pthreads_sync_with_lock,
  pthreads_sync_mutex_get,
  pthreads_sync_mutex_set,
  pthreads_sync_mutex_update,
  coop_sync_new_atomic,
  pthreads_sync_atomic_load,
  pthreads_sync_atomic_store,
  pthreads_sync_atomic_add,
  pthreads_sync_atomic_cas,
  pthreads_http_fetch,
  pthreads_http_serve_start,
  pthreads_http_serve,
  pthreads_http_stop_server,
  coop_http_server_port
};

#endif /* TL_HAVE_PTHREADS */

static const TLRuntimeVTable* g_tl_runtime_vtable = NULL;

const TLRuntimeVTable* tl_runtime_default_cooperative(void) {
  return &g_tl_runtime_coop_vtable;
}

const TLRuntimeVTable* tl_runtime_default_pthreads(void) {
#if TL_HAVE_PTHREADS
  return &g_tl_runtime_pthreads_vtable;
#else
  return &g_tl_runtime_coop_vtable;
#endif
}

void tl_runtime_register(const TLRuntimeVTable* vtable) {
#if TL_HAVE_PTHREADS
  pthread_mutex_lock(&g_runtime_mutex);
#endif
  g_tl_runtime_vtable = vtable ? vtable : tl_runtime_default_pthreads();
#if TL_HAVE_PTHREADS
  pthread_mutex_unlock(&g_runtime_mutex);
#endif
}

const TLRuntimeVTable* tl_runtime_get(void) {
  if (!g_tl_runtime_vtable) {
    tl_runtime_register(tl_runtime_default_pthreads());
  }
  return g_tl_runtime_vtable;
}

/* --- Public TypeLang Stdlib Exports Dispatching via TLRuntimeVTable --- */

void* Async_spawn(void* fn) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_spawn ? rt->async_spawn(fn) : coop_async_spawn(fn);
}

void* Async_resolve(void* val) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_resolve ? rt->async_resolve(val) : coop_async_resolve(val);
}

void* Async_await(void* fut) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_await ? rt->async_await(fut) : coop_async_await(fut);
}

void* Async_blockOn(void* fut) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_block_on ? rt->async_block_on(fut) : Async_await(fut);
}

void* Async_all(void* futures) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_all ? rt->async_all(futures) : coop_async_all(futures);
}

void* Async_race(void* futures) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_race ? rt->async_race(futures) : coop_async_race(futures);
}

void* Async_sleep(double ms) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_sleep ? rt->async_sleep(ms) : coop_async_sleep(ms);
}

void* Async_yieldNow(void) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->async_yield_now ? rt->async_yield_now() : coop_async_yield_now();
}

void* Thread_spawn(void* fn) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->thread_spawn ? rt->thread_spawn(fn) : coop_thread_spawn(fn);
}

void* Thread_join(void* handle) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->thread_join ? rt->thread_join(handle) : coop_thread_join(handle);
}

double Thread_cpuCount(void) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->thread_cpu_count ? rt->thread_cpu_count() : 1.0;
}

double Thread_currentId(void) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->thread_current_id ? rt->thread_current_id() : 1.0;
}

void Thread_yieldNow(void) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  if (rt->thread_yield_now) rt->thread_yield_now();
}

void* Channel_unbounded(void) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->channel_unbounded ? rt->channel_unbounded() : coop_channel_unbounded();
}

void* Channel_bounded(double cap) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->channel_bounded ? rt->channel_bounded(cap) : coop_channel_bounded(cap);
}

bool Channel_send(void* ch, void* val) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->channel_send ? rt->channel_send(ch, val) : coop_channel_send(ch, val);
}

void* Channel_recv(void* ch) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->channel_recv ? rt->channel_recv(ch) : coop_channel_recv(ch);
}

void* Channel_tryRecv(void* ch) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->channel_try_recv ? rt->channel_try_recv(ch) : coop_channel_try_recv(ch);
}

void Channel_close(void* ch) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  if (rt->channel_close) rt->channel_close(ch);
}

bool Channel_isClosed(void* ch) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->channel_is_closed ? rt->channel_is_closed(ch) : true;
}

double Channel_len(void* ch) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->channel_len ? rt->channel_len(ch) : 0.0;
}

void* Sync_newMutex(void* initial) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_new_mutex ? rt->sync_new_mutex(initial) : coop_sync_new_mutex(initial);
}

void* Sync_withLock(void* mutex, void* fn) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_with_lock ? rt->sync_with_lock(mutex, fn) : coop_sync_with_lock(mutex, fn);
}

void* Sync_get(void* mutex) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_mutex_get ? rt->sync_mutex_get(mutex) : coop_sync_mutex_get(mutex);
}

void Sync_set(void* mutex, void* val) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  if (rt->sync_mutex_set) rt->sync_mutex_set(mutex, val);
}

void* Sync_update(void* mutex, void* fn) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_mutex_update ? rt->sync_mutex_update(mutex, fn) : coop_sync_mutex_update(mutex, fn);
}

void* Sync_newAtomic(double initial) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_new_atomic ? rt->sync_new_atomic(initial) : coop_sync_new_atomic(initial);
}

double Sync_load(void* atomic) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_atomic_load ? rt->sync_atomic_load(atomic) : 0.0;
}

void Sync_store(void* atomic, double val) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  if (rt->sync_atomic_store) rt->sync_atomic_store(atomic, val);
}

double Sync_add(void* atomic, double delta) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_atomic_add ? rt->sync_atomic_add(atomic, delta) : 0.0;
}

bool Sync_compareAndSwap(void* atomic, double expected, double desired) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->sync_atomic_cas ? rt->sync_atomic_cas(atomic, expected, desired) : false;
}

void* HTTP_response(double status, const char* body, const char* content_type) {
  return make_http_server_response(status, body, content_type);
}

void* HTTP_text(double status, const char* body) {
  return make_http_server_response(status, body, "text/plain; charset=utf-8");
}

void* HTTP_json(double status, const char* body) {
  return make_http_server_response(status, body, "application/json; charset=utf-8");
}

void* HTTP_fetch(const char* url) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->http_fetch ? rt->http_fetch("GET", url, NULL, "") : coop_http_fetch("GET", url, NULL, "");
}

void* HTTP_fetchWith(const char* method, const char* url, void* headers, const char* body) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->http_fetch ? rt->http_fetch(method, url, headers, body) : coop_http_fetch(method, url, headers, body);
}

void HTTP_serve(double port, void* handler) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  if (rt->http_serve) rt->http_serve(port, handler);
}

void* HTTP_serveAsync(double port, void* handler) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->http_serve_start ? rt->http_serve_start(port, handler) : make_http_server_handle_record(0, 0);
}

void HTTP_stopServer(void* server) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  if (rt->http_stop_server) rt->http_stop_server(server);
}

double HTTP_serverPort(void* server) {
  const TLRuntimeVTable* rt = tl_runtime_get();
  return rt->http_server_port ? rt->http_server_port(server) : coop_http_server_port(server);
}

/* ============================================================================
 * Path, Base64, URL, and Time Standard Library Implementations
 * ============================================================================ */

static char* tl_path_slashify(const char* p) {
  if (!p) return tl_strdup_scoped("");
  size_t n = strlen(p);
  char* out = (char*)tl_alloc_zero(n + 1u, NULL);
  for (size_t i = 0u; i < n; i++) {
    out[i] = (p[i] == '\\') ? '/' : p[i];
  }
  out[n] = '\0';
  return out;
}

char* Path_normalize(const char* p) {
  char* raw = tl_path_slashify(p);
  size_t rlen = strlen(raw);
  if (rlen == 0u) return tl_strdup_scoped(".");
  bool is_abs = raw[0] == '/';
  bool trailing = rlen > 1u && raw[rlen - 1u] == '/';

  size_t cap = 16u;
  size_t count = 0u;
  const char** parts = (const char**)malloc(cap * sizeof(const char*));
  if (!parts) abort();

  size_t i = 0u;
  while (i <= rlen) {
    size_t st = i;
    while (i < rlen && raw[i] != '/') i++;
    size_t slen = i - st;
    if (slen > 0u) {
      if (slen == 1u && raw[st] == '.') {
        /* skip "." */
      } else if (slen == 2u && raw[st] == '.' && raw[st + 1u] == '.') {
        if (count > 0u && strcmp(parts[count - 1u], "..") != 0) {
          count--;
        } else if (!is_abs) {
          if (count >= cap) {
            cap *= 2u;
            parts = (const char**)realloc(parts, cap * sizeof(const char*));
            if (!parts) abort();
          }
          parts[count++] = tl_strdup_scoped("..");
        }
      } else {
        if (count >= cap) {
          cap *= 2u;
          parts = (const char**)realloc(parts, cap * sizeof(const char*));
          if (!parts) abort();
        }
        parts[count++] = tl_strdup_range(raw + st, slen);
      }
    }
    i++;
  }

  if (count == 0u) {
    free(parts);
    return tl_strdup_scoped(is_abs ? "/" : ".");
  }

  TLStrBuf sb = { NULL, 0u, 0u };
  if (is_abs) sb_push_char(&sb, '/');
  for (size_t k = 0u; k < count; k++) {
    if (k > 0u) sb_push_char(&sb, '/');
    sb_push_str(&sb, parts[k]);
  }
  if (trailing && sb.len > 0u && sb.buf[sb.len - 1u] != '/') {
    sb_push_char(&sb, '/');
  }
  char* res = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped(".");
  free(sb.buf);
  free(parts);
  return res;
}

char* Path_joinAll(void* parts) {
  if (!parts) return tl_strdup_scoped(".");
  size_t n = array_len_u(parts);
  TLStrBuf sb = { NULL, 0u, 0u };
  bool any = false;
  for (size_t i = 0u; i < n; i++) {
    void* elem = array_get_idx(parts, i);
    const char* s = elem ? _tl_any_to_string(elem) : "";
    if (s && s[0] != '\0') {
      if (any) sb_push_char(&sb, '/');
      sb_push_str(&sb, s);
      any = true;
    }
  }
  if (!any) {
    free(sb.buf);
    return tl_strdup_scoped(".");
  }
  char* norm = Path_normalize(sb.buf ? sb.buf : "");
  free(sb.buf);
  return norm;
}

char* Path_join(const char* a, const char* b) {
  const char* sa = a ? a : "";
  const char* sb = b ? b : "";
  if (sa[0] == '\0' && sb[0] == '\0') return tl_strdup_scoped(".");
  if (sa[0] == '\0') return Path_normalize(sb);
  if (sb[0] == '\0') return Path_normalize(sa);
  TLStrBuf buf = { NULL, 0u, 0u };
  sb_push_str(&buf, sa);
  sb_push_char(&buf, '/');
  sb_push_str(&buf, sb);
  char* norm = Path_normalize(buf.buf ? buf.buf : "");
  free(buf.buf);
  return norm;
}

bool Path_isAbsolute(const char* p) {
  if (!p || p[0] == '\0') return false;
  if (p[0] == '/') return true;
  bool is_alpha = (p[0] >= 'a' && p[0] <= 'z') || (p[0] >= 'A' && p[0] <= 'Z');
  if (is_alpha && p[1] == ':' && (p[2] == '/' || p[2] == '\\')) return true;
  return false;
}

char* Path_basename(const char* p) {
  char* r = tl_path_slashify(p);
  size_t len = strlen(r);
  if (len == 0u) return tl_strdup_scoped("");
  while (len > 1u && r[len - 1u] == '/') len--;
  r[len] = '\0';
  if (len == 1u && r[0] == '/') return tl_strdup_scoped("/");
  const char* last_slash = strrchr(r, '/');
  return last_slash ? tl_strdup_scoped(last_slash + 1) : r;
}

char* Path_dirname(const char* p) {
  char* r = tl_path_slashify(p);
  size_t len = strlen(r);
  if (len == 0u) return tl_strdup_scoped(".");
  while (len > 1u && r[len - 1u] == '/') len--;
  r[len] = '\0';
  if (len == 1u && r[0] == '/') return tl_strdup_scoped("/");
  const char* last_slash = strrchr(r, '/');
  if (!last_slash) return tl_strdup_scoped(".");
  size_t idx = (size_t)(last_slash - r);
  if (idx == 0u) return tl_strdup_scoped("/");
  return tl_strdup_range(r, idx);
}

char* Path_extname(const char* p) {
  char* b = Path_basename(p);
  if (b[0] == '\0' || strcmp(b, "/") == 0 || strcmp(b, ".") == 0 || strcmp(b, "..") == 0) {
    return tl_strdup_scoped("");
  }
  const char* dot = strrchr(b, '.');
  if (!dot || dot == b) return tl_strdup_scoped("");
  return tl_strdup_scoped(dot);
}

char* Path_stem(const char* p) {
  char* b = Path_basename(p);
  if (b[0] == '\0' || strcmp(b, "/") == 0) return b;
  char* ext = Path_extname(b);
  size_t elen = strlen(ext);
  size_t blen = strlen(b);
  if (elen > 0u && elen < blen) {
    return tl_strdup_range(b, blen - elen);
  }
  return b;
}

char* Path_withExt(const char* p, const char* ext) {
  char* r = tl_path_slashify(p);
  if (r[0] == '\0') return tl_strdup_scoped("");
  char* d = Path_dirname(r);
  char* s = Path_stem(r);
  const char* re = ext ? ext : "";
  TLStrBuf nb = { NULL, 0u, 0u };
  sb_push_str(&nb, s);
  if (re[0] != '\0') {
    if (re[0] != '.') sb_push_char(&nb, '.');
    sb_push_str(&nb, re);
  }
  TLStrBuf full = { NULL, 0u, 0u };
  if (strcmp(d, ".") == 0) {
    sb_push_str(&full, nb.buf ? nb.buf : "");
  } else if (strcmp(d, "/") == 0) {
    sb_push_char(&full, '/');
    sb_push_str(&full, nb.buf ? nb.buf : "");
  } else {
    sb_push_str(&full, d);
    sb_push_char(&full, '/');
    sb_push_str(&full, nb.buf ? nb.buf : "");
  }
  char* res = full.buf ? tl_strdup_scoped(full.buf) : tl_strdup_scoped("");
  free(nb.buf);
  free(full.buf);
  return res;
}

void* Path_split(const char* p) {
  char* n = Path_normalize(p);
  if (strcmp(n, ".") == 0 || strcmp(n, "/") == 0) {
    return array_alloc(0u);
  }
  TLArray* out = array_alloc(0u);
  size_t len = strlen(n);
  size_t i = 0u;
  while (i < len) {
    while (i < len && n[i] == '/') i++;
    size_t st = i;
    while (i < len && n[i] != '/') i++;
    if (i > st) {
      array_append_in_place(out, tl_strdup_range(n + st, i - st));
    }
  }
  return out;
}

static int tl_b64_val(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
  if (c >= 'a' && c <= 'z') return (int)(c - 'a' + 26);
  if (c >= '0' && c <= '9') return (int)(c - '0' + 52);
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static char* tl_b64_encode_bytes(const unsigned char* bytes, size_t len, bool url_safe) {
  static const char std_alpha[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  static const char url_alpha[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const char* alpha = url_safe ? url_alpha : std_alpha;
  TLStrBuf sb = { NULL, 0u, 0u };
  for (size_t i = 0u; i < len; i += 3u) {
    bool h1 = (i + 1u) < len;
    bool h2 = (i + 2u) < len;
    uint32_t b0 = (uint32_t)bytes[i];
    uint32_t b1 = h1 ? (uint32_t)bytes[i + 1u] : 0u;
    uint32_t b2 = h2 ? (uint32_t)bytes[i + 2u] : 0u;
    uint32_t t = (b0 << 16) | (b1 << 8) | b2;
    sb_push_char(&sb, alpha[(t >> 18) & 63u]);
    sb_push_char(&sb, alpha[(t >> 12) & 63u]);
    if (h1) sb_push_char(&sb, alpha[(t >> 6) & 63u]);
    else if (!url_safe) sb_push_char(&sb, '=');
    if (h2) sb_push_char(&sb, alpha[t & 63u]);
    else if (!url_safe) sb_push_char(&sb, '=');
  }
  char* out = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("");
  free(sb.buf);
  return out;
}

static char* tl_b64_decode_impl(const char* input, bool url_safe, bool* out_ok) {
  if (!input) {
    if (out_ok) *out_ok = true;
    return tl_strdup_scoped("");
  }
  TLStrBuf clean = { NULL, 0u, 0u };
  for (size_t i = 0u; input[i] != '\0'; i++) {
    unsigned char ch = (unsigned char)input[i];
    if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') continue;
    if (url_safe && ch == '-') ch = '+';
    else if (url_safe && ch == '_') ch = '/';
    sb_push_char(&clean, (char)ch);
  }
  if (clean.len == 0u) {
    free(clean.buf);
    if (out_ok) *out_ok = true;
    return tl_strdup_scoped("");
  }
  if (url_safe) {
    size_t rem = clean.len % 4u;
    if (rem == 1u) {
      free(clean.buf);
      if (out_ok) *out_ok = false;
      return NULL;
    }
    if (rem == 2u) { sb_push_char(&clean, '='); sb_push_char(&clean, '='); }
    else if (rem == 3u) { sb_push_char(&clean, '='); }
  } else if (clean.len % 4u != 0u) {
    free(clean.buf);
    if (out_ok) *out_ok = false;
    return NULL;
  }

  size_t clen = clean.len;
  size_t pad = 0u;
  if (clen >= 2u && clean.buf[clen - 1u] == '=' && clean.buf[clen - 2u] == '=') pad = 2u;
  else if (clen >= 1u && clean.buf[clen - 1u] == '=') pad = 1u;

  for (size_t i = 0u; i < clen; i++) {
    unsigned char ch = (unsigned char)clean.buf[i];
    if (ch == '=') {
      if (i < clen - pad) {
        free(clean.buf);
        if (out_ok) *out_ok = false;
        return NULL;
      }
    } else if (tl_b64_val(ch) < 0) {
      free(clean.buf);
      if (out_ok) *out_ok = false;
      return NULL;
    }
  }

  size_t out_len = (clen / 4u) * 3u - pad;
  char* out = (char*)tl_alloc_zero(out_len + 1u, NULL);
  size_t oi = 0u;
  for (size_t i = 0u; i < clen; i += 4u) {
    int c0 = tl_b64_val((unsigned char)clean.buf[i]);
    int c1 = tl_b64_val((unsigned char)clean.buf[i + 1u]);
    int c2 = clean.buf[i + 2u] == '=' ? 0 : tl_b64_val((unsigned char)clean.buf[i + 2u]);
    int c3 = clean.buf[i + 3u] == '=' ? 0 : tl_b64_val((unsigned char)clean.buf[i + 3u]);
    uint32_t t = ((uint32_t)c0 << 18) | ((uint32_t)c1 << 12) | ((uint32_t)c2 << 6) | (uint32_t)c3;
    if (oi < out_len) out[oi++] = (char)((t >> 16) & 0xffu);
    if (oi < out_len) out[oi++] = (char)((t >> 8) & 0xffu);
    if (oi < out_len) out[oi++] = (char)(t & 0xffu);
  }
  out[out_len] = '\0';
  free(clean.buf);
  if (out_ok) *out_ok = true;
  return out;
}

char* Base64_encode(const char* input) {
  const unsigned char* bytes = (const unsigned char*)(input ? input : "");
  return tl_b64_encode_bytes(bytes, strlen((const char*)bytes), false);
}

char* Base64_decode(const char* encoded) {
  bool ok = false;
  char* out = tl_b64_decode_impl(encoded, false, &ok);
  if (!ok) _tl_panic("Base64.decode: invalid Base64 input", 1);
  return out ? out : tl_strdup_scoped("");
}

char* Base64_encodeUrl(const char* input) {
  const unsigned char* bytes = (const unsigned char*)(input ? input : "");
  return tl_b64_encode_bytes(bytes, strlen((const char*)bytes), true);
}

char* Base64_decodeUrl(const char* encoded) {
  bool ok = false;
  char* out = tl_b64_decode_impl(encoded, true, &ok);
  if (!ok) _tl_panic("Base64.decodeUrl: invalid Base64URL input", 1);
  return out ? out : tl_strdup_scoped("");
}

bool Base64_isValid(const char* input) {
  if (!input) return true;
  bool has_std = false;
  bool has_url = false;
  size_t non_ws = 0u;
  for (size_t i = 0u; input[i] != '\0'; i++) {
    char c = input[i];
    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') continue;
    non_ws++;
    if (c == '+' || c == '/') has_std = true;
    if (c == '-' || c == '_') has_url = true;
  }
  if (non_ws == 0u) return true;
  if (has_std && has_url) return false;
  bool ok = false;
  tl_b64_decode_impl(input, !has_std, &ok);
  return ok;
}

static char* tl_strdup_lower_range_str(const char* s, size_t n) {
  char* out = (char*)tl_alloc_zero(n + 1u, NULL);
  for (size_t i = 0u; i < n; i++) {
    char c = s[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    out[i] = c;
  }
  out[n] = '\0';
  return out;
}

static bool tl_is_valid_scheme(const char* s, size_t n) {
  if (n == 0u) return false;
  char c0 = s[0];
  if (!((c0 >= 'A' && c0 <= 'Z') || (c0 >= 'a' && c0 <= 'z'))) return false;
  for (size_t i = 1u; i < n; i++) {
    char c = s[i];
    bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
              c == '+' || c == '.' || c == '-';
    if (!ok) return false;
  }
  return true;
}

static void tl_url_parse_raw(
  const char* raw,
  char** out_protocol,
  char** out_host,
  char** out_hostname,
  char** out_port,
  char** out_pathname,
  char** out_search,
  char** out_hash,
  char** out_origin
) {
  *out_protocol = tl_strdup_scoped("");
  *out_host = tl_strdup_scoped("");
  *out_hostname = tl_strdup_scoped("");
  *out_port = tl_strdup_scoped("");
  *out_pathname = tl_strdup_scoped("");
  *out_search = tl_strdup_scoped("");
  *out_hash = tl_strdup_scoped("");
  *out_origin = tl_strdup_scoped("");
  if (!raw) return;

  size_t st = 0u;
  size_t en = strlen(raw);
  tl_trim_ascii_span(raw, &st, &en);
  const char* s = raw + st;
  size_t slen = en - st;

  const char* sep = NULL;
  for (size_t i = 0u; i + 2u < slen; i++) {
    if (s[i] == ':' && s[i + 1u] == '/' && s[i + 2u] == '/') {
      sep = s + i;
      break;
    }
  }
  if (!sep || sep == s) return;
  size_t scheme_len = (size_t)(sep - s);
  if (!tl_is_valid_scheme(s, scheme_len)) return;

  TLStrBuf proto_sb = { NULL, 0u, 0u };
  char* low_scheme = tl_strdup_lower_range_str(s, scheme_len);
  sb_push_str(&proto_sb, low_scheme);
  sb_push_char(&proto_sb, ':');
  char* protocol = tl_strdup_scoped(proto_sb.buf);
  free(proto_sb.buf);

  s = sep + 3;
  slen -= scheme_len + 3u;

  size_t hash_pos = slen;
  for (size_t i = 0u; i < slen; i++) {
    if (s[i] == '#') { hash_pos = i; break; }
  }
  char* hash = hash_pos < slen ? tl_strdup_range(s + hash_pos, slen - hash_pos) : tl_strdup_scoped("");
  slen = hash_pos;

  size_t query_pos = slen;
  for (size_t i = 0u; i < slen; i++) {
    if (s[i] == '?') { query_pos = i; break; }
  }
  char* search = query_pos < slen ? tl_strdup_range(s + query_pos, slen - query_pos) : tl_strdup_scoped("");
  slen = query_pos;

  size_t slash_pos = slen;
  for (size_t i = 0u; i < slen; i++) {
    if (s[i] == '/') { slash_pos = i; break; }
  }
  char* pathname = slash_pos < slen ? tl_strdup_range(s + slash_pos, slen - slash_pos) : tl_strdup_scoped("/");
  if (pathname[0] == '\0') pathname = tl_strdup_scoped("/");

  const char* auth = s;
  size_t auth_len = slash_pos;
  for (size_t i = auth_len; i > 0u; i--) {
    if (auth[i - 1u] == '@') {
      auth += i;
      auth_len -= i;
      break;
    }
  }

  char* hostname = NULL;
  char* port = tl_strdup_scoped("");
  if (auth_len > 0u && auth[0] == '[') {
    size_t close_idx = auth_len;
    for (size_t i = 1u; i < auth_len; i++) {
      if (auth[i] == ']') { close_idx = i; break; }
    }
    if (close_idx < auth_len) {
      hostname = tl_strdup_lower_range_str(auth, close_idx + 1u);
      if (close_idx + 1u < auth_len && auth[close_idx + 1u] == ':') {
        port = tl_strdup_range(auth + close_idx + 2u, auth_len - (close_idx + 2u));
      }
    } else {
      hostname = tl_strdup_lower_range_str(auth, auth_len);
    }
  } else {
    size_t colon_idx = auth_len;
    for (size_t i = auth_len; i > 0u; i--) {
      if (auth[i - 1u] == ':') { colon_idx = i - 1u; break; }
    }
    if (colon_idx < auth_len) {
      hostname = tl_strdup_lower_range_str(auth, colon_idx);
      port = tl_strdup_range(auth + colon_idx + 1u, auth_len - colon_idx - 1u);
    } else {
      hostname = tl_strdup_lower_range_str(auth, auth_len);
    }
  }

  if ((strcmp(protocol, "http:") == 0 && strcmp(port, "80") == 0) ||
      (strcmp(protocol, "https:") == 0 && strcmp(port, "443") == 0) ||
      (strcmp(protocol, "ws:") == 0 && strcmp(port, "80") == 0) ||
      (strcmp(protocol, "wss:") == 0 && strcmp(port, "443") == 0)) {
    port = tl_strdup_scoped("");
  }

  char* host = tl_strdup_scoped(hostname);
  if (port[0] != '\0') {
    TLStrBuf hsb = { NULL, 0u, 0u };
    sb_push_str(&hsb, hostname);
    sb_push_char(&hsb, ':');
    sb_push_str(&hsb, port);
    host = tl_strdup_scoped(hsb.buf);
    free(hsb.buf);
  }

  char* origin = tl_strdup_scoped("");
  if (host[0] != '\0') {
    TLStrBuf osb = { NULL, 0u, 0u };
    sb_push_str(&osb, protocol);
    sb_push_str(&osb, "//");
    sb_push_str(&osb, host);
    origin = tl_strdup_scoped(osb.buf);
    free(osb.buf);
  }

  *out_protocol = protocol;
  *out_host = host;
  *out_hostname = hostname;
  *out_port = port;
  *out_pathname = pathname;
  *out_search = search;
  *out_hash = hash;
  *out_origin = origin;
}

void* URL_parse(const char* raw) {
  char *protocol, *host, *hostname, *port, *pathname, *search, *hash, *origin;
  tl_url_parse_raw(raw, &protocol, &host, &hostname, &port, &pathname, &search, &hash, &origin);
  void* rec = _tl_record_new();
  _tl_record_set(rec, "protocol", protocol);
  _tl_record_set(rec, "host", host);
  _tl_record_set(rec, "hostname", hostname);
  _tl_record_set(rec, "port", port);
  _tl_record_set(rec, "pathname", pathname);
  _tl_record_set(rec, "search", search);
  _tl_record_set(rec, "hash", hash);
  _tl_record_set(rec, "origin", origin);
  return rec;
}

static const char* tl_rec_str_field(void* rec, const char* key) {
  void* v = _tl_record_get(rec, key);
  if (!v) return "";
  return _tl_any_to_string(v);
}

char* URL_format(void* parts) {
  const char* rp = parts ? tl_rec_str_field(parts, "protocol") : "";
  const char* rh = parts ? tl_rec_str_field(parts, "host") : "";
  const char* rhn = parts ? tl_rec_str_field(parts, "hostname") : "";
  const char* rpt = parts ? tl_rec_str_field(parts, "port") : "";
  const char* rpa = parts ? tl_rec_str_field(parts, "pathname") : "";
  const char* rs = parts ? tl_rec_str_field(parts, "search") : "";
  const char* rha = parts ? tl_rec_str_field(parts, "hash") : "";

  TLStrBuf sb = { NULL, 0u, 0u };
  bool has_proto = rp[0] != '\0';
  bool has_auth = rh[0] != '\0' || rhn[0] != '\0' || rpt[0] != '\0';
  if (has_proto || has_auth) {
    if (has_proto) {
      size_t plen = strlen(rp);
      sb_push_str(&sb, rp);
      if (rp[plen - 1u] != ':') sb_push_char(&sb, ':');
    }
    sb_push_str(&sb, "//");
    if (rh[0] != '\0') {
      sb_push_str(&sb, rh);
    } else {
      sb_push_str(&sb, rhn);
      if (rpt[0] != '\0') {
        sb_push_char(&sb, ':');
        sb_push_str(&sb, rpt);
      }
    }
  }
  if (rpa[0] == '\0') {
    sb_push_char(&sb, '/');
  } else {
    if (rpa[0] != '/') sb_push_char(&sb, '/');
    sb_push_str(&sb, rpa);
  }
  if (rs[0] != '\0') {
    if (rs[0] != '?') sb_push_char(&sb, '?');
    sb_push_str(&sb, rs);
  }
  if (rha[0] != '\0') {
    if (rha[0] != '#') sb_push_char(&sb, '#');
    sb_push_str(&sb, rha);
  }
  char* out = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("/");
  free(sb.buf);
  return out;
}

char* URL_encode(const char* input) {
  return HTTP_urlEncode(input);
}

static char* tl_url_decode_span(const char* s, size_t len, bool plus_as_space) {
  TLStrBuf sb = { NULL, 0u, 0u };
  for (size_t i = 0u; i < len; i++) {
    char c = s[i];
    if (plus_as_space && c == '+') {
      sb_push_char(&sb, ' ');
    } else if (c == '%' && i + 2u < len) {
      int h1 = tl_hex_digit(s[i + 1u]);
      int h2 = tl_hex_digit(s[i + 2u]);
      if (h1 >= 0 && h2 >= 0) {
        sb_push_char(&sb, (char)((h1 << 4) | h2));
        i += 2u;
      } else {
        sb_push_char(&sb, c);
      }
    } else {
      sb_push_char(&sb, c);
    }
  }
  char* out = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("");
  free(sb.buf);
  return out;
}

char* URL_decode(const char* encoded) {
  if (!encoded) return tl_strdup_scoped("");
  return tl_url_decode_span(encoded, strlen(encoded), false);
}

static void tl_query_slice(const char* input, const char** out_start, size_t* out_len) {
  if (!input) {
    *out_start = "";
    *out_len = 0u;
    return;
  }
  const char* q = strchr(input, '?');
  const char* s = q ? (q + 1) : input;
  const char* h = strchr(s, '#');
  size_t len = h ? (size_t)(h - s) : strlen(s);
  if (len > 0u && s[0] == '?') { s++; len--; }
  *out_start = s;
  *out_len = len;
}

void* URL_parseQuery(const char* input) {
  void* m = Map_new();
  const char* s = NULL;
  size_t len = 0u;
  tl_query_slice(input, &s, &len);
  size_t i = 0u;
  while (i < len) {
    size_t st = i;
    while (i < len && s[i] != '&') i++;
    size_t plen = i - st;
    if (plen > 0u) {
      size_t eq = plen;
      for (size_t j = 0u; j < plen; j++) {
        if (s[st + j] == '=') { eq = j; break; }
      }
      if (eq < plen) {
        char* k = tl_url_decode_span(s + st, eq, true);
        char* v = tl_url_decode_span(s + st + eq + 1u, plen - eq - 1u, true);
        Map_set(m, k, v);
      } else {
        char* k = tl_url_decode_span(s + st, plen, true);
        Map_set(m, k, tl_strdup_scoped(""));
      }
    }
    i++;
  }
  return m;
}

char* URL_buildQuery(void* params) {
  if (!params) return tl_strdup_scoped("");
  TLStrBuf sb = { NULL, 0u, 0u };
  bool first = true;
  if (obj_kind_of(params) == TL_OBJ_MAP) {
    TLMap* m = (TLMap*)params;
    for (size_t i = 0u; i < m->entry_len; i++) {
      if (!m->entries[i].alive) continue;
      if (!first) sb_push_char(&sb, '&');
      first = false;
      sb_push_str(&sb, URL_encode(m->entries[i].key));
      sb_push_char(&sb, '=');
      sb_push_str(&sb, URL_encode(m->entries[i].val ? _tl_any_to_string(m->entries[i].val) : ""));
    }
  } else if (obj_kind_of(params) == TL_OBJ_RECORD) {
    TLRecord* r = (TLRecord*)params;
    for (size_t i = 0u; i < r->len; i++) {
      if (!first) sb_push_char(&sb, '&');
      first = false;
      sb_push_str(&sb, URL_encode(r->entries[i].key ? r->entries[i].key : ""));
      sb_push_char(&sb, '=');
      sb_push_str(&sb, URL_encode(r->entries[i].val ? _tl_any_to_string(r->entries[i].val) : ""));
    }
  }
  char* out = sb.buf ? tl_strdup_scoped(sb.buf) : tl_strdup_scoped("");
  free(sb.buf);
  return out;
}

char* URL_getParam(const char* url_or_query, const char* key) {
  const char* target = key ? key : "";
  const char* s = NULL;
  size_t len = 0u;
  tl_query_slice(url_or_query, &s, &len);
  char* found = tl_strdup_scoped("");
  size_t i = 0u;
  while (i < len) {
    size_t st = i;
    while (i < len && s[i] != '&') i++;
    size_t plen = i - st;
    if (plen > 0u) {
      size_t eq = plen;
      for (size_t j = 0u; j < plen; j++) {
        if (s[st + j] == '=') { eq = j; break; }
      }
      char* k = tl_url_decode_span(s + st, eq < plen ? eq : plen, true);
      if (strcmp(k, target) == 0) {
        found = eq < plen
          ? tl_url_decode_span(s + st + eq + 1u, plen - eq - 1u, true)
          : tl_strdup_scoped("");
      }
    }
    i++;
  }
  return found;
}

bool URL_hasParam(const char* url_or_query, const char* key) {
  const char* target = key ? key : "";
  const char* s = NULL;
  size_t len = 0u;
  tl_query_slice(url_or_query, &s, &len);
  size_t i = 0u;
  while (i < len) {
    size_t st = i;
    while (i < len && s[i] != '&') i++;
    size_t plen = i - st;
    if (plen > 0u) {
      size_t eq = plen;
      for (size_t j = 0u; j < plen; j++) {
        if (s[st + j] == '=') { eq = j; break; }
      }
      char* k = tl_url_decode_span(s + st, eq < plen ? eq : plen, true);
      if (strcmp(k, target) == 0) return true;
    }
    i++;
  }
  return false;
}

bool URL_isValid(const char* raw) {
  char *protocol, *host, *hostname, *port, *pathname, *search, *hash, *origin;
  tl_url_parse_raw(raw, &protocol, &host, &hostname, &port, &pathname, &search, &hash, &origin);
  return protocol[0] != '\0' && hostname[0] != '\0';
}

/* --- Pure integer UTC calendar helpers (exact JS Date.UTC parity) --- */

static int64_t tl_floor_div_i64(int64_t a, int64_t b) {
  int64_t q = a / b;
  int64_t r = a % b;
  if (r != 0 && ((r < 0) != (b < 0))) q--;
  return q;
}

static int64_t tl_floor_mod_i64(int64_t a, int64_t b) {
  return a - tl_floor_div_i64(a, b) * b;
}

static int64_t tl_days_from_civil(int64_t y, int64_t m, int64_t d) {
  int64_t m0 = m - 1;
  y += tl_floor_div_i64(m0, 12);
  int64_t nm = tl_floor_mod_i64(m0, 12) + 1;
  int64_t cy = y - (nm <= 2 ? 1 : 0);
  int64_t era = (cy >= 0 ? cy : cy - 399) / 400;
  int64_t yoe = cy - era * 400;
  int64_t doy = (153 * (nm + (nm > 2 ? -3 : 9)) + 2) / 5;
  int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468 + (d - 1);
}

static void tl_civil_from_days(int64_t z, int64_t* yr, int* mo, int* da) {
  z += 719468;
  int64_t era = (z >= 0 ? z : z - 146096) / 146097;
  int64_t doe = z - era * 146097;
  int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  int64_t y = yoe + era * 400;
  int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  int64_t mp = (5 * doy + 2) / 153;
  int64_t d = doy - (153 * mp + 2) / 5 + 1;
  int64_t m = mp + (mp < 10 ? 3 : -9);
  y += (m <= 2 ? 1 : 0);
  *yr = y;
  *mo = (int)m;
  *da = (int)d;
}

static void tl_unpack_utc_ms(double raw_ms, int64_t* yr, int* mo, int* da, int* ho, int* mi, int* se, int* ms_part, int* wday) {
  int64_t total_ms = (raw_ms == raw_ms) ? (int64_t)raw_ms : 0;
  int64_t days = tl_floor_div_i64(total_ms, 86400000);
  int64_t rem_ms = tl_floor_mod_i64(total_ms, 86400000);
  tl_civil_from_days(days, yr, mo, da);
  int64_t tot_sec = rem_ms / 1000;
  *ms_part = (int)(rem_ms % 1000);
  *ho = (int)(tot_sec / 3600);
  *mi = (int)((tot_sec % 3600) / 60);
  *se = (int)(tot_sec % 60);
  *wday = (int)tl_floor_mod_i64(days + 4, 7);
}

double Time_now(void) {
  return time_now();
}

double Time_nowSeconds(void) {
  return (double)((int64_t)(time_now() / 1000.0));
}

double Time_fromParts(double year, double month, double day, double hours, double minutes, double seconds) {
  int64_t y = (int64_t)year;
  int64_t m = (int64_t)month;
  int64_t d = (int64_t)day;
  int64_t h = (int64_t)hours;
  int64_t mi = (int64_t)minutes;
  int64_t s = (int64_t)seconds;
  int64_t days = tl_days_from_civil(y, m, d);
  int64_t total_ms = ((days * 24 + h) * 60 + mi) * 60 * 1000 + s * 1000;
  return (double)total_ms;
}

double Time_year(double ms) {
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  return (double)y;
}

double Time_month(double ms) {
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  return (double)mo;
}

double Time_day(double ms) {
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  return (double)da;
}

double Time_hours(double ms) {
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  return (double)ho;
}

double Time_minutes(double ms) {
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  return (double)mi;
}

double Time_seconds(double ms) {
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  return (double)se;
}

double Time_weekday(double ms) {
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  return (double)wd;
}

char* Time_formatIso(double ms) {
  if (ms != ms) return tl_strdup_scoped("1970-01-01T00:00:00.000Z");
  int64_t y; int mo, da, ho, mi, se, f, wd;
  tl_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  char buf[128];
  if (y < 0) {
    snprintf(buf, sizeof(buf), "-%04lld-%02d-%02dT%02d:%02d:%02d.%03dZ",
             (long long)(-y), mo, da, ho, mi, se, f);
  } else {
    snprintf(buf, sizeof(buf), "%04lld-%02d-%02dT%02d:%02d:%02d.%03dZ",
             (long long)y, mo, da, ho, mi, se, f);
  }
  return tl_strdup_scoped(buf);
}

static bool tl_parse_digits_n(const char* p, size_t n, int64_t* out) {
  int64_t v = 0;
  for (size_t i = 0u; i < n; i++) {
    if (p[i] < '0' || p[i] > '9') return false;
    v = v * 10 + (p[i] - '0');
  }
  *out = v;
  return true;
}

double Time_parseIso(const char* iso) {
  if (!iso) return 0.0;
  size_t st = 0u;
  size_t en = strlen(iso);
  tl_trim_ascii_span(iso, &st, &en);
  const char* s = iso + st;
  size_t len = en - st;
  size_t pos = 0u;

  int ysign = 1;
  if (pos < len && s[pos] == '-') { ysign = -1; pos++; }
  int64_t yr = 0, mo = 0, da = 0, ho = 0, mi = 0, se = 0, frac = 0;
  if (pos + 10u > len) return 0.0;
  if (!tl_parse_digits_n(s + pos, 4u, &yr)) return 0.0;
  pos += 4u;
  if (s[pos++] != '-') return 0.0;
  if (!tl_parse_digits_n(s + pos, 2u, &mo)) return 0.0;
  pos += 2u;
  if (s[pos++] != '-') return 0.0;
  if (!tl_parse_digits_n(s + pos, 2u, &da)) return 0.0;
  pos += 2u;

  int64_t tz_off_min = 0;
  if (pos < len) {
    if (s[pos] != 'T' && s[pos] != 't' && s[pos] != ' ') return 0.0;
    pos++;
    if (pos + 5u > len) return 0.0;
    if (!tl_parse_digits_n(s + pos, 2u, &ho)) return 0.0;
    pos += 2u;
    if (s[pos++] != ':') return 0.0;
    if (!tl_parse_digits_n(s + pos, 2u, &mi)) return 0.0;
    pos += 2u;
    if (pos < len && s[pos] == ':') {
      pos++;
      if (pos + 2u > len || !tl_parse_digits_n(s + pos, 2u, &se)) return 0.0;
      pos += 2u;
      if (pos < len && s[pos] == '.') {
        pos++;
        size_t fstart = pos;
        int64_t mult = 100;
        while (pos < len && s[pos] >= '0' && s[pos] <= '9') {
          if (mult > 0) {
            frac += (s[pos] - '0') * mult;
            mult /= 10;
          }
          pos++;
        }
        if (pos == fstart) return 0.0;
      }
    }
    if (pos < len) {
      if (s[pos] == 'Z' || s[pos] == 'z') {
        pos++;
      } else if (s[pos] == '+' || s[pos] == '-') {
        int sign = (s[pos] == '+') ? 1 : -1;
        pos++;
        int64_t oh = 0, om = 0;
        if (pos + 2u > len || !tl_parse_digits_n(s + pos, 2u, &oh)) return 0.0;
        pos += 2u;
        if (pos < len && s[pos] == ':') pos++;
        if (pos + 2u > len || !tl_parse_digits_n(s + pos, 2u, &om)) return 0.0;
        pos += 2u;
        tz_off_min = sign * (oh * 60 + om);
      } else {
        return 0.0;
      }
    }
  }
  if (pos != len) return 0.0;
  yr *= ysign;
  int64_t days = tl_days_from_civil(yr, mo, da);
  int64_t utc_ms = ((days * 24 + ho) * 60 + mi) * 60000 + se * 1000 + frac;
  utc_ms -= tz_off_min * 60000;
  return (double)utc_ms;
}

double Time_addSeconds(double ms, double sec) { return ms + sec * 1000.0; }
double Time_addMinutes(double ms, double min) { return ms + min * 60000.0; }
double Time_addHours(double ms, double hrs) { return ms + hrs * 3600000.0; }
double Time_addDays(double ms, double days) { return ms + days * 86400000.0; }
double Time_diffMs(double a, double b) { return a - b; }
void Time_sleep(double ms) { OS_sleep(ms); }

/* ============================================================================
 * 13. Raylib 2D Graphics, Input, Collision & ImGui Immediate-Mode UI Runtime
 *     Pure C11 RGBA8888 software rasterizer + dynamic OS windowing (X11/Win32)
 *     + deterministic headless mode (TL_HEADLESS=1 / no DISPLAY / __wasi__).
 * ============================================================================ */

#if !defined(__wasi__)

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

typedef struct {
  uint8_t r;
  uint8_t g;
  uint8_t b;
  uint8_t a;
} TLRColor;

static void tl_gfx_copy_str(char* dst, size_t cap, const char* src) {
  if (!dst || cap == 0u) return;
  if (!src) {
    dst[0] = '\0';
    return;
  }
  size_t i = 0u;
  while (i + 1u < cap && src[i] != '\0') {
    dst[i] = src[i];
    i++;
  }
  dst[i] = '\0';
}

static char* tl_gfx_strdup_malloc(const char* s) {
  const char* src = s ? s : "";
  size_t n = strlen(src);
  char* out = (char*)malloc(n + 1u);
  if (!out) abort();
  memcpy(out, src, n + 1u);
  return out;
}

static uint8_t tl_clamp_u8(double v) {
  if (v <= 0.0 || v != v) return 0u;
  if (v >= 255.0) return 255u;
  return (uint8_t)(v + 0.5);
}

static int tl_gfx_hex_digit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
  if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
  return -1;
}

static bool tl_str_eq_ci(const char* a, const char* b) {
  if (!a || !b) return false;
  while (*a && *b) {
    if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return false;
    a++; b++;
  }
  return *a == '\0' && *b == '\0';
}

static TLRColor tl_parse_color(const char* s) {
  TLRColor def = { 255u, 255u, 255u, 255u };
  if (!s) return def;
  while (*s && isspace((unsigned char)*s)) s++;
  if (*s == '\0') return def;

  if (s[0] == '#') {
    size_t len = strlen(s + 1);
    const char* h = s + 1;
    if (len == 3 || len == 4) {
      int r = tl_gfx_hex_digit(h[0]), g = tl_gfx_hex_digit(h[1]), b = tl_gfx_hex_digit(h[2]);
      int a = (len == 4) ? tl_gfx_hex_digit(h[3]) : 15;
      if (r >= 0 && g >= 0 && b >= 0 && a >= 0) {
        TLRColor c = { (uint8_t)(r * 17), (uint8_t)(g * 17), (uint8_t)(b * 17), (uint8_t)(a * 17) };
        return c;
      }
    } else if (len >= 6) {
      int r1 = tl_gfx_hex_digit(h[0]), r2 = tl_gfx_hex_digit(h[1]);
      int g1 = tl_gfx_hex_digit(h[2]), g2 = tl_gfx_hex_digit(h[3]);
      int b1 = tl_gfx_hex_digit(h[4]), b2 = tl_gfx_hex_digit(h[5]);
      if (r1 >= 0 && r2 >= 0 && g1 >= 0 && g2 >= 0 && b1 >= 0 && b2 >= 0) {
        uint8_t a = 255u;
        if (len >= 8) {
          int a1 = tl_gfx_hex_digit(h[6]), a2 = tl_gfx_hex_digit(h[7]);
          if (a1 >= 0 && a2 >= 0) a = (uint8_t)((a1 << 4) | a2);
        }
        TLRColor c = { (uint8_t)((r1 << 4) | r2), (uint8_t)((g1 << 4) | g2), (uint8_t)((b1 << 4) | b2), a };
        return c;
      }
    }
    return def;
  }

  if (strncmp(s, "rgba(", 5) == 0 || strncmp(s, "rgb(", 4) == 0) {
    bool has_a = (s[3] == 'a');
    const char* p = strchr(s, '(');
    if (p) {
      double vals[4] = { 255.0, 255.0, 255.0, 1.0 };
      int idx = 0;
      p++;
      while (*p && idx < 4) {
        while (*p && (isspace((unsigned char)*p) || *p == ',')) p++;
        if (*p == ')' || *p == '\0') break;
        char* endp = NULL;
        double v = strtod(p, &endp);
        if (endp == p) break;
        vals[idx++] = v;
        p = endp;
      }
      uint8_t a = 255u;
      if (has_a && idx >= 4) {
        a = tl_clamp_u8(vals[3] <= 1.0 ? vals[3] * 255.0 : vals[3]);
      }
      TLRColor c = { tl_clamp_u8(vals[0]), tl_clamp_u8(vals[1]), tl_clamp_u8(vals[2]), a };
      return c;
    }
  }

  if (tl_str_eq_ci(s, "transparent") || tl_str_eq_ci(s, "blank")) { TLRColor c = {0,0,0,0}; return c; }
  if (tl_str_eq_ci(s, "white")) { TLRColor c = {255,255,255,255}; return c; }
  if (tl_str_eq_ci(s, "black")) { TLRColor c = {0,0,0,255}; return c; }
  if (tl_str_eq_ci(s, "red")) { TLRColor c = {230,41,55,255}; return c; }
  if (tl_str_eq_ci(s, "green")) { TLRColor c = {0,228,48,255}; return c; }
  if (tl_str_eq_ci(s, "blue")) { TLRColor c = {0,121,241,255}; return c; }
  if (tl_str_eq_ci(s, "yellow")) { TLRColor c = {253,249,0,255}; return c; }
  if (tl_str_eq_ci(s, "cyan")) { TLRColor c = {34,211,238,255}; return c; }
  if (tl_str_eq_ci(s, "magenta")) { TLRColor c = {255,0,255,255}; return c; }
  return def;
}

static char* tl_format_rgba(TLRColor c) {
  char buf[384];
  if (c.a == 255u) {
    snprintf(buf, sizeof(buf), "rgb(%u, %u, %u)", (unsigned)c.r, (unsigned)c.g, (unsigned)c.b);
  } else {
    snprintf(buf, sizeof(buf), "rgba(%u, %u, %u, %.3f)",
             (unsigned)c.r, (unsigned)c.g, (unsigned)c.b, (double)c.a / 255.0);
  }
  return tl_gfx_strdup_malloc(buf);
}

/* 5x7 ASCII font bitmap (ASCII 32..126), 5 bytes per char, bits 0..6 = top..bottom */
static const uint8_t TL_FONT5X7[95][5] = {
  {0x00,0x00,0x00,0x00,0x00}, /* ' ' */
  {0x00,0x00,0x5F,0x00,0x00}, /* '!' */
  {0x00,0x07,0x00,0x07,0x00}, /* '"' */
  {0x14,0x7F,0x14,0x7F,0x14}, /* '#' */
  {0x24,0x2A,0x7F,0x2A,0x12}, /* '$' */
  {0x23,0x13,0x08,0x64,0x62}, /* '%' */
  {0x36,0x49,0x55,0x22,0x50}, /* '&' */
  {0x00,0x05,0x03,0x00,0x00}, /* ''' */
  {0x00,0x1C,0x22,0x41,0x00}, /* '(' */
  {0x00,0x41,0x22,0x1C,0x00}, /* ')' */
  {0x08,0x2A,0x1C,0x2A,0x08}, /* '*' */
  {0x08,0x08,0x3E,0x08,0x08}, /* '+' */
  {0x00,0x50,0x30,0x00,0x00}, /* ',' */
  {0x08,0x08,0x08,0x08,0x08}, /* '-' */
  {0x00,0x60,0x60,0x00,0x00}, /* '.' */
  {0x20,0x10,0x08,0x04,0x02}, /* '/' */
  {0x3E,0x51,0x49,0x45,0x3E}, /* '0' */
  {0x00,0x42,0x7F,0x40,0x00}, /* '1' */
  {0x42,0x61,0x51,0x49,0x46}, /* '2' */
  {0x21,0x41,0x45,0x4B,0x31}, /* '3' */
  {0x18,0x14,0x12,0x7F,0x10}, /* '4' */
  {0x27,0x45,0x45,0x45,0x39}, /* '5' */
  {0x3C,0x4A,0x49,0x49,0x30}, /* '6' */
  {0x01,0x71,0x09,0x05,0x03}, /* '7' */
  {0x36,0x49,0x49,0x49,0x36}, /* '8' */
  {0x06,0x49,0x49,0x29,0x1E}, /* '9' */
  {0x00,0x36,0x36,0x00,0x00}, /* ':' */
  {0x00,0x56,0x36,0x00,0x00}, /* ';' */
  {0x00,0x08,0x14,0x22,0x41}, /* '<' */
  {0x14,0x14,0x14,0x14,0x14}, /* '=' */
  {0x41,0x22,0x14,0x08,0x00}, /* '>' */
  {0x02,0x01,0x51,0x09,0x06}, /* '?' */
  {0x32,0x49,0x79,0x41,0x3E}, /* '@' */
  {0x7E,0x11,0x11,0x11,0x7E}, /* 'A' */
  {0x7F,0x49,0x49,0x49,0x36}, /* 'B' */
  {0x3E,0x41,0x41,0x41,0x22}, /* 'C' */
  {0x7F,0x41,0x41,0x22,0x1C}, /* 'D' */
  {0x7F,0x49,0x49,0x49,0x41}, /* 'E' */
  {0x7F,0x09,0x09,0x01,0x01}, /* 'F' */
  {0x3E,0x41,0x41,0x51,0x32}, /* 'G' */
  {0x7F,0x08,0x08,0x08,0x7F}, /* 'H' */
  {0x00,0x41,0x7F,0x41,0x00}, /* 'I' */
  {0x20,0x40,0x41,0x3F,0x01}, /* 'J' */
  {0x7F,0x08,0x14,0x22,0x41}, /* 'K' */
  {0x7F,0x40,0x40,0x40,0x40}, /* 'L' */
  {0x7F,0x02,0x04,0x02,0x7F}, /* 'M' */
  {0x7F,0x04,0x08,0x10,0x7F}, /* 'N' */
  {0x3E,0x41,0x41,0x41,0x3E}, /* 'O' */
  {0x7F,0x09,0x09,0x09,0x06}, /* 'P' */
  {0x3E,0x41,0x51,0x21,0x5E}, /* 'Q' */
  {0x7F,0x09,0x19,0x29,0x46}, /* 'R' */
  {0x46,0x49,0x49,0x49,0x31}, /* 'S' */
  {0x01,0x01,0x7F,0x01,0x01}, /* 'T' */
  {0x3F,0x40,0x40,0x40,0x3F}, /* 'U' */
  {0x1F,0x20,0x40,0x20,0x1F}, /* 'V' */
  {0x7F,0x20,0x18,0x20,0x7F}, /* 'W' */
  {0x63,0x14,0x08,0x14,0x63}, /* 'X' */
  {0x03,0x04,0x78,0x04,0x03}, /* 'Y' */
  {0x61,0x51,0x49,0x45,0x43}, /* 'Z' */
  {0x00,0x00,0x7F,0x41,0x41}, /* '[' */
  {0x02,0x04,0x08,0x10,0x20}, /* '\' */
  {0x41,0x41,0x7F,0x00,0x00}, /* ']' */
  {0x04,0x02,0x01,0x02,0x04}, /* '^' */
  {0x40,0x40,0x40,0x40,0x40}, /* '_' */
  {0x00,0x01,0x02,0x04,0x00}, /* '`' */
  {0x20,0x54,0x54,0x54,0x78}, /* 'a' */
  {0x7F,0x48,0x44,0x44,0x38}, /* 'b' */
  {0x38,0x44,0x44,0x44,0x20}, /* 'c' */
  {0x38,0x44,0x44,0x48,0x7F}, /* 'd' */
  {0x38,0x54,0x54,0x54,0x18}, /* 'e' */
  {0x08,0x7E,0x09,0x01,0x02}, /* 'f' */
  {0x08,0x14,0x54,0x54,0x3C}, /* 'g' */
  {0x7F,0x08,0x04,0x04,0x78}, /* 'h' */
  {0x00,0x44,0x7D,0x40,0x00}, /* 'i' */
  {0x20,0x40,0x44,0x3D,0x00}, /* 'j' */
  {0x00,0x7F,0x10,0x28,0x44}, /* 'k' */
  {0x00,0x41,0x7F,0x40,0x00}, /* 'l' */
  {0x7C,0x04,0x18,0x04,0x78}, /* 'm' */
  {0x7C,0x08,0x04,0x04,0x78}, /* 'n' */
  {0x38,0x44,0x44,0x44,0x38}, /* 'o' */
  {0x7C,0x14,0x14,0x14,0x08}, /* 'p' */
  {0x08,0x14,0x14,0x18,0x7C}, /* 'q' */
  {0x7C,0x08,0x04,0x04,0x08}, /* 'r' */
  {0x48,0x54,0x54,0x54,0x20}, /* 's' */
  {0x04,0x3F,0x44,0x40,0x20}, /* 't' */
  {0x3C,0x40,0x40,0x20,0x7C}, /* 'u' */
  {0x1C,0x20,0x40,0x20,0x1C}, /* 'v' */
  {0x3C,0x40,0x30,0x40,0x3C}, /* 'w' */
  {0x44,0x28,0x10,0x28,0x44}, /* 'x' */
  {0x0C,0x50,0x50,0x50,0x3C}, /* 'y' */
  {0x44,0x64,0x54,0x4C,0x44}, /* 'z' */
  {0x00,0x08,0x36,0x41,0x00}, /* '{' */
  {0x00,0x00,0x7F,0x00,0x00}, /* '|' */
  {0x00,0x41,0x36,0x08,0x00}, /* '}' */
  {0x08,0x04,0x08,0x10,0x08}  /* '~' */
};

#define TL_MAX_KEY 512
#define TL_MAX_GUI_WINS 32
#define TL_MAX_GUI_WIDGETS 256
#define TL_MAX_TEXT_BUF 256

typedef struct {
  char title[96];
  double x, y, w, h;
  bool collapsed;
  bool dragging;
  double drag_ox, drag_oy;
  bool initialized;
} TLGuiWinState;

typedef struct {
  char key[128];
  bool focused;
  bool combo_open;
  bool color_open;
  char text_buf[TL_MAX_TEXT_BUF];
  double slider_val;
} TLGuiWidgetState;

typedef struct {
  bool in_use;
  int kind; /* 1 = combo popup, 2 = color popup */
  char key[128];
  double x, y, w;
  int selected;
  int count;
  char items[16][64];
  char color[64];
} TLGuiPopup;

typedef struct {
  bool ready;
  bool should_close;
  bool headless;
  bool in_drawing;
  bool in_loop;
  bool drew_this_frame;
  int width;
  int height;
  char title[128];
  double target_fps;
  double dt;
  double fps;
  double start_time;
  double last_frame_time;
  uint64_t frame_count;

  uint32_t* fb;
  size_t fb_pixels;

  int clip_x0, clip_y0, clip_x1, clip_y1;
  bool cam_active;
  double cam_ox, cam_oy, cam_tx, cam_ty, cam_rot, cam_zoom;

  uint8_t key_down[TL_MAX_KEY];
  uint8_t key_prev[TL_MAX_KEY];
  int key_queue[32];
  int key_q_len;
  char char_queue[32];
  int char_q_len;

  uint8_t mouse_down[8];
  uint8_t mouse_prev[8];
  double mouse_x, mouse_y, mouse_px, mouse_py, wheel_move;

  /* ImGui state */
  char theme[32];
  bool ig_has_window;
  bool ig_win_open;
  TLGuiWinState ig_wins[TL_MAX_GUI_WINS];
  int ig_win_count;
  int ig_cur_win;
  double ig_cur_x, ig_cur_y, ig_row_h;
  double ig_last_x, ig_last_y, ig_last_w, ig_last_h;
  double ig_indent;
  int ig_cols, ig_col_idx;
  double ig_col_start_y, ig_col_max_y;
  bool ig_same_line;
  double ig_same_line_spacing;
  bool ig_last_hovered;
  bool ig_capture_mouse;
  bool ig_capture_kbd;
  TLGuiWidgetState ig_widgets[TL_MAX_GUI_WIDGETS];
  int ig_widget_count;
  TLGuiPopup ig_popup;

#if defined(__linux__)
  void* x11_so;
  void* x11_dpy;
  int x11_screen;
  unsigned long x11_win;
  unsigned long x11_wm_del;
  void* x11_gc;
  void* x11_img;
  void* (*x_open_display)(const char*);
  int (*x_close_display)(void*);
  int (*x_default_screen)(void*);
  unsigned long (*x_root_window)(void*, int);
  unsigned long (*x_black_pixel)(void*, int);
  unsigned long (*x_white_pixel)(void*, int);
  void* (*x_default_visual)(void*, int);
  int (*x_default_depth)(void*, int);
  void* (*x_default_gc)(void*, int);
  unsigned long (*x_create_simple_window)(void*, unsigned long, int, int, unsigned int, unsigned int, unsigned int, unsigned long, unsigned long);
  int (*x_destroy_window)(void*, unsigned long);
  int (*x_store_name)(void*, unsigned long, const char*);
  int (*x_select_input)(void*, unsigned long, long);
  int (*x_map_window)(void*, unsigned long);
  unsigned long (*x_intern_atom)(void*, const char*, int);
  int (*x_set_wm_protocols)(void*, unsigned long, unsigned long*, int);
  void* (*x_create_image)(void*, void*, unsigned int, int, int, char*, unsigned int, unsigned int, int, int);
  int (*x_put_image)(void*, unsigned long, void*, void*, int, int, int, int, unsigned int, unsigned int);
  int (*x_pending)(void*);
  int (*x_next_event)(void*, void*);
  int (*x_flush)(void*);
  int (*x_lookup_string)(void*, char*, int, unsigned long*, void*);
#elif defined(_WIN32)
  void* hwnd;
  void* u32_mod;
  void* gdi_mod;
#endif
} TLGfxState;

static TLGfxState g_gfx = { 0 };

static double tl_gfx_now_sec(void) {
#if defined(_WIN32)
  return (double)clock() / (double)CLOCKS_PER_SEC;
#else
  struct timespec ts;
  if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
  }
  return (double)time(NULL);
#endif
}

static void tl_gfx_sleep_ms(double ms) {
  if (ms <= 0.0) return;
#if defined(_WIN32)
  OS_sleep(ms);
#else
  struct timespec req;
  req.tv_sec = (time_t)(ms / 1000.0);
  req.tv_nsec = (long)((ms - (double)req.tv_sec * 1000.0) * 1000000.0);
  if (req.tv_nsec < 0) req.tv_nsec = 0;
  if (req.tv_nsec >= 1000000000L) { req.tv_sec += 1; req.tv_nsec -= 1000000000L; }
  nanosleep(&req, NULL);
#endif
}

static void tl_gfx_reset_clip(void) {
  g_gfx.clip_x0 = 0;
  g_gfx.clip_y0 = 0;
  g_gfx.clip_x1 = g_gfx.width;
  g_gfx.clip_y1 = g_gfx.height;
}

static void tl_gfx_xform(double wx, double wy, double* sx, double* sy) {
  if (!g_gfx.cam_active) {
    *sx = wx;
    *sy = wy;
    return;
  }
  double dx = (wx - g_gfx.cam_tx) * g_gfx.cam_zoom;
  double dy = (wy - g_gfx.cam_ty) * g_gfx.cam_zoom;
  double c = cos(g_gfx.cam_rot);
  double s = sin(g_gfx.cam_rot);
  *sx = g_gfx.cam_ox + dx * c - dy * s;
  *sy = g_gfx.cam_oy + dx * s + dy * c;
}

static void tl_gfx_blend_px(int x, int y, TLRColor c) {
  if (!g_gfx.fb || c.a == 0u) return;
  if (x < g_gfx.clip_x0 || x >= g_gfx.clip_x1 || y < g_gfx.clip_y0 || y >= g_gfx.clip_y1) return;
  if (x < 0 || x >= g_gfx.width || y < 0 || y >= g_gfx.height) return;
  size_t idx = (size_t)y * (size_t)g_gfx.width + (size_t)x;
  if (c.a == 255u) {
    g_gfx.fb[idx] = 0xFF000000u | ((uint32_t)c.r << 16) | ((uint32_t)c.g << 8) | (uint32_t)c.b;
    return;
  }
  uint32_t dst = g_gfx.fb[idx];
  uint32_t dr = (dst >> 16) & 0xFFu;
  uint32_t dg = (dst >> 8) & 0xFFu;
  uint32_t db = dst & 0xFFu;
  uint32_t a = c.a;
  uint32_t ia = 255u - a;
  uint32_t rr = (c.r * a + dr * ia + 127u) / 255u;
  uint32_t gg = (c.g * a + dg * ia + 127u) / 255u;
  uint32_t bb = (c.b * a + db * ia + 127u) / 255u;
  g_gfx.fb[idx] = 0xFF000000u | (rr << 16) | (gg << 8) | bb;
}

static void tl_raw_clear(TLRColor c) {
  if (!g_gfx.fb) return;
  uint32_t px = 0xFF000000u | ((uint32_t)c.r << 16) | ((uint32_t)c.g << 8) | (uint32_t)c.b;
  if (c.a == 255u) {
    for (size_t i = 0; i < g_gfx.fb_pixels; i++) g_gfx.fb[i] = px;
  } else {
    for (int y = 0; y < g_gfx.height; y++) {
      for (int x = 0; x < g_gfx.width; x++) tl_gfx_blend_px(x, y, c);
    }
  }
}

static void tl_raw_fill_rect(double rx, double ry, double rw, double rh, TLRColor c) {
  if (!g_gfx.fb || c.a == 0u || rw <= 0.0 || rh <= 0.0) return;
  int x0 = (int)floor(rx), y0 = (int)floor(ry);
  int x1 = (int)ceil(rx + rw), y1 = (int)ceil(ry + rh);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  if (c.a == 255u) {
    uint32_t px = 0xFF000000u | ((uint32_t)c.r << 16) | ((uint32_t)c.g << 8) | (uint32_t)c.b;
    for (int y = y0; y < y1; y++) {
      uint32_t* row = g_gfx.fb + (size_t)y * (size_t)g_gfx.width;
      for (int x = x0; x < x1; x++) row[x] = px;
    }
  } else {
    for (int y = y0; y < y1; y++) {
      for (int x = x0; x < x1; x++) tl_gfx_blend_px(x, y, c);
    }
  }
}

static void tl_raw_stroke_rect(double rx, double ry, double rw, double rh, double thick, TLRColor c) {
  if (thick < 1.0) thick = 1.0;
  tl_raw_fill_rect(rx, ry, rw, thick, c);
  tl_raw_fill_rect(rx, ry + rh - thick, rw, thick, c);
  tl_raw_fill_rect(rx, ry, thick, rh, c);
  tl_raw_fill_rect(rx + rw - thick, ry, thick, rh, c);
}

static void tl_raw_fill_rounded_rect(double rx, double ry, double rw, double rh, double rad, TLRColor c) {
  if (rad <= 0.5) { tl_raw_fill_rect(rx, ry, rw, rh, c); return; }
  double mr = (rw < rh ? rw : rh) * 0.5;
  if (rad > mr) rad = mr;
  int x0 = (int)floor(rx), y0 = (int)floor(ry);
  int x1 = (int)ceil(rx + rw), y1 = (int)ceil(ry + rh);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  double cx0 = rx + rad, cy0 = ry + rad;
  double cx1 = rx + rw - rad, cy1 = ry + rh - rad;
  double r2 = rad * rad;
  for (int y = y0; y < y1; y++) {
    double py = (double)y + 0.5;
    for (int x = x0; x < x1; x++) {
      double px = (double)x + 0.5;
      double dx = (px < cx0) ? (cx0 - px) : (px > cx1 ? (px - cx1) : 0.0);
      double dy = (py < cy0) ? (cy0 - py) : (py > cy1 ? (py - cy1) : 0.0);
      if (dx * dx + dy * dy <= r2) tl_gfx_blend_px(x, y, c);
    }
  }
}

static void tl_raw_line_thick(double x1, double y1, double x2, double y2, double thick, TLRColor c) {
  if (c.a == 0u) return;
  if (thick <= 1.2) {
    double dx = x2 - x1, dy = y2 - y1;
    double steps = fabs(dx) > fabs(dy) ? fabs(dx) : fabs(dy);
    if (steps < 1.0) { tl_gfx_blend_px((int)floor(x1), (int)floor(y1), c); return; }
    int n = (int)ceil(steps);
    for (int i = 0; i <= n; i++) {
      double t = (double)i / (double)n;
      tl_gfx_blend_px((int)floor(x1 + dx * t + 0.5), (int)floor(y1 + dy * t + 0.5), c);
    }
    return;
  }
  double r = thick * 0.5;
  int minx = (int)floor((x1 < x2 ? x1 : x2) - r - 1.0);
  int miny = (int)floor((y1 < y2 ? y1 : y2) - r - 1.0);
  int maxx = (int)ceil((x1 > x2 ? x1 : x2) + r + 1.0);
  int maxy = (int)ceil((y1 > y2 ? y1 : y2) + r + 1.0);
  if (minx < g_gfx.clip_x0) minx = g_gfx.clip_x0;
  if (miny < g_gfx.clip_y0) miny = g_gfx.clip_y0;
  if (maxx > g_gfx.clip_x1) maxx = g_gfx.clip_x1;
  if (maxy > g_gfx.clip_y1) maxy = g_gfx.clip_y1;
  double vx = x2 - x1, vy = y2 - y1;
  double len2 = vx * vx + vy * vy;
  double r2 = r * r;
  for (int y = miny; y < maxy; y++) {
    double py = (double)y + 0.5;
    for (int x = minx; x < maxx; x++) {
      double px = (double)x + 0.5;
      double t = len2 > 1e-9 ? ((px - x1) * vx + (py - y1) * vy) / len2 : 0.0;
      if (t < 0.0) t = 0.0; else if (t > 1.0) t = 1.0;
      double nx = x1 + t * vx - px, ny = y1 + t * vy - py;
      if (nx * nx + ny * ny <= r2) tl_gfx_blend_px(x, y, c);
    }
  }
}

static void tl_raw_fill_circle(double cx, double cy, double rad, TLRColor c) {
  if (rad <= 0.0 || c.a == 0u) return;
  int x0 = (int)floor(cx - rad), y0 = (int)floor(cy - rad);
  int x1 = (int)ceil(cx + rad), y1 = (int)ceil(cy + rad);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  double r2 = rad * rad;
  for (int y = y0; y < y1; y++) {
    double dy = (double)y + 0.5 - cy;
    double dy2 = dy * dy;
    for (int x = x0; x < x1; x++) {
      double dx = (double)x + 0.5 - cx;
      if (dx * dx + dy2 <= r2) tl_gfx_blend_px(x, y, c);
    }
  }
}

static void tl_raw_stroke_circle(double cx, double cy, double rad, TLRColor c) {
  if (rad <= 0.0 || c.a == 0u) return;
  int segs = (int)(rad * 0.65);
  if (segs < 24) segs = 24;
  if (segs > 180) segs = 180;
  double prev_x = cx + rad, prev_y = cy;
  for (int i = 1; i <= segs; i++) {
    double ang = ((double)i / (double)segs) * 2.0 * M_PI;
    double nx = cx + cos(ang) * rad;
    double ny = cy + sin(ang) * rad;
    tl_raw_line_thick(prev_x, prev_y, nx, ny, 1.2, c);
    prev_x = nx; prev_y = ny;
  }
}

static double tl_raw_measure_text(const char* text, double fontSize) {
  if (!text) return 0.0;
  double sc = (fontSize > 0.0 ? fontSize : 14.0) / 7.0;
  return (double)strlen(text) * (6.0 * sc);
}

static void tl_raw_draw_text(const char* text, double x, double y, double fontSize, TLRColor c) {
  if (!text || c.a == 0u) return;
  double sc = (fontSize > 0.0 ? fontSize : 14.0) / 7.0;
  int cell = (int)floor(sc);
  if (cell < 1) cell = 1;
  double cur_x = x;
  for (size_t i = 0; text[i] != '\0'; i++) {
    unsigned char ch = (unsigned char)text[i];
    if (ch >= 32u && ch <= 126u) {
      const uint8_t* cols = TL_FONT5X7[ch - 32u];
      for (int col = 0; col < 5; col++) {
        uint8_t bits = cols[col];
        for (int row = 0; row < 7; row++) {
          if (bits & (1u << row)) {
            double px = cur_x + (double)col * sc;
            double py = y + (double)row * sc;
            if (cell == 1) {
              tl_gfx_blend_px((int)floor(px + 0.5), (int)floor(py + 0.5), c);
            } else {
              tl_raw_fill_rect(px, py, sc, sc, c);
            }
          }
        }
      }
    }
    cur_x += 6.0 * sc;
  }
}

static void tl_gfx_fill_triangle(double x1, double y1, double x2, double y2, double x3, double y3, TLRColor c) {
  if (c.a == 0u) return;
  double minxd = x1 < x2 ? (x1 < x3 ? x1 : x3) : (x2 < x3 ? x2 : x3);
  double maxxd = x1 > x2 ? (x1 > x3 ? x1 : x3) : (x2 > x3 ? x2 : x3);
  double minyd = y1 < y2 ? (y1 < y3 ? y1 : y3) : (y2 < y3 ? y2 : y3);
  double maxyd = y1 > y2 ? (y1 > y3 ? y1 : y3) : (y2 > y3 ? y2 : y3);
  int x0 = (int)floor(minxd), x1i = (int)ceil(maxxd);
  int y0 = (int)floor(minyd), y1i = (int)ceil(maxyd);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1i > g_gfx.clip_x1) x1i = g_gfx.clip_x1;
  if (y1i > g_gfx.clip_y1) y1i = g_gfx.clip_y1;
  double denom = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3);
  if (fabs(denom) < 1e-9) return;
  for (int y = y0; y < y1i; y++) {
    double py = (double)y + 0.5;
    for (int x = x0; x < x1i; x++) {
      double px = (double)x + 0.5;
      double w1 = ((y2 - y3) * (px - x3) + (x3 - x2) * (py - y3)) / denom;
      double w2 = ((y3 - y1) * (px - x3) + (x1 - x3) * (py - y3)) / denom;
      double w3 = 1.0 - w1 - w2;
      if (w1 >= -1e-4 && w2 >= -1e-4 && w3 >= -1e-4) tl_gfx_blend_px(x, y, c);
    }
  }
}

/* --- OS Windowing Backend (Linux dynamic X11 / Windows dynamic GDI / Headless) --- */

static void tl_gfx_record_key(int key, bool down, char ch) {
  if (key > 0 && key < TL_MAX_KEY) {
    if (down && !g_gfx.key_down[key] && g_gfx.key_q_len < 32) {
      g_gfx.key_queue[g_gfx.key_q_len++] = key;
    }
    g_gfx.key_down[key] = down ? 1u : 0u;
  }
  if (down && ch >= 32 && ch < 127 && g_gfx.char_q_len < 32) {
    g_gfx.char_queue[g_gfx.char_q_len++] = ch;
  }
}

#if defined(__linux__)
typedef struct { int type; unsigned long serial; int send_event; void* display; unsigned long window; unsigned long root; unsigned long subwindow; unsigned long time; int x; int y; int x_root; int y_root; unsigned int state; unsigned int keycode; int same_screen; } TLXKeyEv;
typedef struct { int type; unsigned long serial; int send_event; void* display; unsigned long window; unsigned long root; unsigned long subwindow; unsigned long time; int x; int y; int x_root; int y_root; unsigned int state; unsigned int button; int same_screen; } TLXBtnEv;
typedef struct { int type; unsigned long serial; int send_event; void* display; unsigned long window; unsigned long root; unsigned long subwindow; unsigned long time; int x; int y; int x_root; int y_root; unsigned int state; char is_hint; int same_screen; } TLXMotEv;
typedef struct { int type; unsigned long serial; int send_event; void* display; unsigned long window; unsigned long message_type; int format; union { char b[20]; short s[10]; long l[5]; } data; } TLXClientEv;
typedef union { int type; TLXKeyEv xkey; TLXBtnEv xbutton; TLXMotEv xmotion; TLXClientEv xclient; long pad[24]; } TLXEv;

static int tl_x11_keysym_to_raylib(unsigned long ks) {
  if (ks >= 'a' && ks <= 'z') return (int)(ks - 'a' + 'A');
  if (ks >= 'A' && ks <= 'Z') return (int)ks;
  if (ks >= '0' && ks <= '9') return (int)ks;
  if (ks == ' ') return 32;
  if (ks == 0xff0dUL) return 257; /* Enter */
  if (ks == 0xff1bUL) return 256; /* Escape */
  if (ks == 0xff08UL) return 259; /* Backspace */
  if (ks == 0xff09UL) return 258; /* Tab */
  if (ks == 0xff51UL) return 263; /* Left */
  if (ks == 0xff52UL) return 265; /* Up */
  if (ks == 0xff53UL) return 262; /* Right */
  if (ks == 0xff54UL) return 264; /* Down */
  if (ks == 0xffe1UL || ks == 0xffe2UL) return 340; /* Shift */
  if (ks == 0xffe3UL || ks == 0xffe4UL) return 341; /* Ctrl */
  return (int)(ks & 0x1ffu);
}

static bool tl_gfx_open_native_window(void) {
  const char* hl = getenv("TL_HEADLESS");
  if (hl && strcmp(hl, "1") == 0) return false;
  const char* disp = getenv("DISPLAY");
  if (!disp || disp[0] == '\0') return false;

  void* so = dlopen("libX11.so.6", RTLD_LAZY);
  if (!so) so = dlopen("libX11.so", RTLD_LAZY);
  if (!so) return false;

  g_gfx.x11_so = so;
  g_gfx.x_open_display = (void* (*)(const char*))dlsym(so, "XOpenDisplay");
  g_gfx.x_close_display = (int (*)(void*))dlsym(so, "XCloseDisplay");
  g_gfx.x_default_screen = (int (*)(void*))dlsym(so, "XDefaultScreen");
  g_gfx.x_root_window = (unsigned long (*)(void*, int))dlsym(so, "XRootWindow");
  g_gfx.x_black_pixel = (unsigned long (*)(void*, int))dlsym(so, "XBlackPixel");
  g_gfx.x_white_pixel = (unsigned long (*)(void*, int))dlsym(so, "XWhitePixel");
  g_gfx.x_default_visual = (void* (*)(void*, int))dlsym(so, "XDefaultVisual");
  g_gfx.x_default_depth = (int (*)(void*, int))dlsym(so, "XDefaultDepth");
  g_gfx.x_default_gc = (void* (*)(void*, int))dlsym(so, "XDefaultGC");
  g_gfx.x_create_simple_window = (unsigned long (*)(void*, unsigned long, int, int, unsigned int, unsigned int, unsigned int, unsigned long, unsigned long))dlsym(so, "XCreateSimpleWindow");
  g_gfx.x_destroy_window = (int (*)(void*, unsigned long))dlsym(so, "XDestroyWindow");
  g_gfx.x_store_name = (int (*)(void*, unsigned long, const char*))dlsym(so, "XStoreName");
  g_gfx.x_select_input = (int (*)(void*, unsigned long, long))dlsym(so, "XSelectInput");
  g_gfx.x_map_window = (int (*)(void*, unsigned long))dlsym(so, "XMapWindow");
  g_gfx.x_intern_atom = (unsigned long (*)(void*, const char*, int))dlsym(so, "XInternAtom");
  g_gfx.x_set_wm_protocols = (int (*)(void*, unsigned long, unsigned long*, int))dlsym(so, "XSetWMProtocols");
  g_gfx.x_create_image = (void* (*)(void*, void*, unsigned int, int, int, char*, unsigned int, unsigned int, int, int))dlsym(so, "XCreateImage");
  g_gfx.x_put_image = (int (*)(void*, unsigned long, void*, void*, int, int, int, int, unsigned int, unsigned int))dlsym(so, "XPutImage");
  g_gfx.x_pending = (int (*)(void*))dlsym(so, "XPending");
  g_gfx.x_next_event = (int (*)(void*, void*))dlsym(so, "XNextEvent");
  g_gfx.x_flush = (int (*)(void*))dlsym(so, "XFlush");
  g_gfx.x_lookup_string = (int (*)(void*, char*, int, unsigned long*, void*))dlsym(so, "XLookupString");

  if (!g_gfx.x_open_display || !g_gfx.x_create_simple_window || !g_gfx.x_put_image || !g_gfx.x_create_image) {
    dlclose(so); g_gfx.x11_so = NULL; return false;
  }
  void* dpy = g_gfx.x_open_display(NULL);
  if (!dpy) { dlclose(so); g_gfx.x11_so = NULL; return false; }

  int scr = g_gfx.x_default_screen(dpy);
  unsigned long root = g_gfx.x_root_window(dpy, scr);
  unsigned long black = g_gfx.x_black_pixel(dpy, scr);
  unsigned long win = g_gfx.x_create_simple_window(dpy, root, 40, 40, (unsigned)g_gfx.width, (unsigned)g_gfx.height, 0, black, black);
  if (!win) { g_gfx.x_close_display(dpy); dlclose(so); g_gfx.x11_so = NULL; return false; }

  if (g_gfx.x_store_name) g_gfx.x_store_name(dpy, win, g_gfx.title);
  long mask = (1L<<0) | (1L<<1) | (1L<<2) | (1L<<3) | (1L<<6) | (1L<<15) | (1L<<17);
  if (g_gfx.x_select_input) g_gfx.x_select_input(dpy, win, mask);
  if (g_gfx.x_intern_atom && g_gfx.x_set_wm_protocols) {
    unsigned long wm_del = g_gfx.x_intern_atom(dpy, "WM_DELETE_WINDOW", 0);
    g_gfx.x11_wm_del = wm_del;
    g_gfx.x_set_wm_protocols(dpy, win, &wm_del, 1);
  }
  if (g_gfx.x_map_window) g_gfx.x_map_window(dpy, win);

  void* vis = g_gfx.x_default_visual(dpy, scr);
  int depth = g_gfx.x_default_depth(dpy, scr);
  g_gfx.x11_gc = g_gfx.x_default_gc(dpy, scr);
  g_gfx.x11_img = g_gfx.x_create_image(dpy, vis, (unsigned)depth, 2 /* ZPixmap */, 0,
                                       (char*)g_gfx.fb, (unsigned)g_gfx.width, (unsigned)g_gfx.height,
                                       32, g_gfx.width * 4);
  if (!g_gfx.x11_img) {
    g_gfx.x_destroy_window(dpy, win);
    g_gfx.x_close_display(dpy);
    dlclose(so);
    g_gfx.x11_so = NULL;
    return false;
  }
  g_gfx.x11_dpy = dpy;
  g_gfx.x11_screen = scr;
  g_gfx.x11_win = win;
  if (g_gfx.x_flush) g_gfx.x_flush(dpy);
  return true;
}

static void tl_gfx_pump_native_events(void) {
  if (!g_gfx.x11_dpy || g_gfx.headless) return;
  while (g_gfx.x_pending(g_gfx.x11_dpy) > 0) {
    TLXEv ev;
    memset(&ev, 0, sizeof(ev));
    g_gfx.x_next_event(g_gfx.x11_dpy, &ev);
    if (ev.type == 2 || ev.type == 3) {
      char buf[8] = {0};
      unsigned long ks = 0;
      int cnt = g_gfx.x_lookup_string ? g_gfx.x_lookup_string(&ev.xkey, buf, 7, &ks, NULL) : 0;
      int rk = tl_x11_keysym_to_raylib(ks);
      bool down = (ev.type == 2);
      tl_gfx_record_key(rk, down, (cnt > 0) ? buf[0] : 0);
      if (down && rk == 256) g_gfx.should_close = true;
    } else if (ev.type == 4 || ev.type == 5) {
      bool down = (ev.type == 4);
      g_gfx.mouse_x = (double)ev.xbutton.x;
      g_gfx.mouse_y = (double)ev.xbutton.y;
      if (ev.xbutton.button == 1) g_gfx.mouse_down[0] = down ? 1u : 0u;
      else if (ev.xbutton.button == 3) g_gfx.mouse_down[1] = down ? 1u : 0u;
      else if (ev.xbutton.button == 2) g_gfx.mouse_down[2] = down ? 1u : 0u;
      else if (down && ev.xbutton.button == 4) g_gfx.wheel_move += 1.0;
      else if (down && ev.xbutton.button == 5) g_gfx.wheel_move -= 1.0;
    } else if (ev.type == 6) {
      g_gfx.mouse_x = (double)ev.xmotion.x;
      g_gfx.mouse_y = (double)ev.xmotion.y;
    } else if (ev.type == 33) {
      if ((unsigned long)ev.xclient.data.l[0] == g_gfx.x11_wm_del) {
        g_gfx.should_close = true;
      }
    }
  }
}

static void tl_gfx_present_native(void) {
  if (!g_gfx.x11_dpy || !g_gfx.x11_img || g_gfx.headless) return;
  g_gfx.x_put_image(g_gfx.x11_dpy, g_gfx.x11_win, g_gfx.x11_gc, g_gfx.x11_img,
                    0, 0, 0, 0, (unsigned)g_gfx.width, (unsigned)g_gfx.height);
  if (g_gfx.x_flush) g_gfx.x_flush(g_gfx.x11_dpy);
}

static void tl_gfx_close_native(void) {
  if (g_gfx.x11_dpy) {
    if (g_gfx.x11_win && g_gfx.x_destroy_window) g_gfx.x_destroy_window(g_gfx.x11_dpy, g_gfx.x11_win);
    if (g_gfx.x_close_display) g_gfx.x_close_display(g_gfx.x11_dpy);
    g_gfx.x11_dpy = NULL;
    g_gfx.x11_win = 0;
    g_gfx.x11_img = NULL;
  }
  if (g_gfx.x11_so) { dlclose(g_gfx.x11_so); g_gfx.x11_so = NULL; }
}
#else
static bool tl_gfx_open_native_window(void) { return false; }
static void tl_gfx_pump_native_events(void) {}
static void tl_gfx_present_native(void) {}
static void tl_gfx_close_native(void) {}
#endif

static void tl_gfx_save_ppm_if_requested(void) {
  const char* path = getenv("TL_SAVE_FRAME");
  if (!path || path[0] == '\0' || !g_gfx.fb) return;
  FILE* f = fopen(path, "wb");
  if (!f) return;
  fprintf(f, "P6\n%d %d\n255\n", g_gfx.width, g_gfx.height);
  for (size_t i = 0; i < g_gfx.fb_pixels; i++) {
    uint32_t px = g_gfx.fb[i];
    uint8_t rgb[3] = { (uint8_t)((px >> 16) & 0xFFu), (uint8_t)((px >> 8) & 0xFFu), (uint8_t)(px & 0xFFu) };
    fwrite(rgb, 1, 3, f);
  }
  fclose(f);
}

static void tl_gfx_begin_frame_input(void) {
  memcpy(g_gfx.key_prev, g_gfx.key_down, sizeof(g_gfx.key_down));
  memcpy(g_gfx.mouse_prev, g_gfx.mouse_down, sizeof(g_gfx.mouse_down));
  g_gfx.mouse_px = g_gfx.mouse_x;
  g_gfx.mouse_py = g_gfx.mouse_y;
  g_gfx.wheel_move = 0.0;
  tl_gfx_pump_native_events();
}

static void tl_gfx_step_clock(void) {
  double now = tl_gfx_now_sec();
  if (g_gfx.headless) {
    g_gfx.dt = 1.0 / (g_gfx.target_fps > 0.0 ? g_gfx.target_fps : 60.0);
    g_gfx.fps = g_gfx.target_fps > 0.0 ? g_gfx.target_fps : 60.0;
  } else {
    double target_dt = 1.0 / (g_gfx.target_fps > 0.0 ? g_gfx.target_fps : 60.0);
    double elapsed = now - g_gfx.last_frame_time;
    if (elapsed < target_dt) {
      tl_gfx_sleep_ms((target_dt - elapsed) * 1000.0);
      now = tl_gfx_now_sec();
      elapsed = now - g_gfx.last_frame_time;
    }
    g_gfx.dt = elapsed > 0.0 ? (elapsed < 0.25 ? elapsed : 0.25) : target_dt;
    g_gfx.fps = g_gfx.dt > 1e-6 ? 1.0 / g_gfx.dt : 60.0;
  }
  g_gfx.last_frame_time = now;
  g_gfx.frame_count++;
}

static void tl_gfx_init_common(double width, double height, const char* title, const char* prefix) {
  tl_gfx_close_native();
  int w = width > 16.0 ? (int)width : 800;
  int h = height > 16.0 ? (int)height : 450;
  if (w > 4096) w = 4096;
  if (h > 4096) h = 4096;
  free(g_gfx.fb);
  g_gfx.width = w;
  g_gfx.height = h;
  g_gfx.fb_pixels = (size_t)w * (size_t)h;
  g_gfx.fb = (uint32_t*)calloc(g_gfx.fb_pixels, sizeof(uint32_t));
  if (!g_gfx.fb) abort();

  tl_gfx_copy_str(g_gfx.title, sizeof(g_gfx.title), (title && title[0]) ? title : "TypeLang Window");
  if (g_gfx.target_fps <= 0.0) g_gfx.target_fps = 60.0;
  if (g_gfx.theme[0] == '\0') tl_gfx_copy_str(g_gfx.theme, sizeof(g_gfx.theme), "indigo");
  g_gfx.start_time = tl_gfx_now_sec();
  g_gfx.last_frame_time = g_gfx.start_time;
  g_gfx.dt = 1.0 / g_gfx.target_fps;
  g_gfx.fps = g_gfx.target_fps;
  g_gfx.ready = true;
  g_gfx.should_close = false;
  g_gfx.frame_count = 0;
  g_gfx.cam_active = false;
  tl_gfx_reset_clip();
  tl_raw_clear(tl_parse_color("#0b1020"));

  g_gfx.headless = !tl_gfx_open_native_window();
  if (g_gfx.headless) {
    printf("[%s] %s(%d, %d, \"%s\")\n",
           prefix,
           strcmp(prefix, "ImGui") == 0 ? "init" : "initWindow",
           w, h, g_gfx.title);
    fflush(stdout);
  }
}

/* --- Raylib Public C API --- */

char* Raylib_color(double r, double g, double b, double a) {
  TLRColor c = { tl_clamp_u8(r), tl_clamp_u8(g), tl_clamp_u8(b), tl_clamp_u8(a) };
  return tl_format_rgba(c);
}

char* Raylib_rgb(double r, double g, double b) {
  TLRColor c = { tl_clamp_u8(r), tl_clamp_u8(g), tl_clamp_u8(b), 255u };
  return tl_format_rgba(c);
}

char* Raylib_hexColor(const char* hex) {
  return tl_gfx_strdup_malloc((hex && hex[0]) ? hex : "#ffffff");
}

char* Raylib_fade(const char* color, double alpha) {
  TLRColor c = tl_parse_color(color);
  double al = alpha < 0.0 ? 0.0 : (alpha > 1.0 ? 1.0 : alpha);
  c.a = tl_clamp_u8(al * 255.0);
  return tl_format_rgba(c);
}

void Raylib_initWindow(double width, double height, const char* title) {
  tl_gfx_init_common(width, height, title ? title : "TypeLang Raylib", "Raylib");
}

void Raylib_closeWindow(void) {
  tl_gfx_close_native();
  g_gfx.ready = false;
  g_gfx.should_close = true;
}

bool Raylib_isWindowReady(void) { return g_gfx.ready; }
bool Raylib_windowShouldClose(void) { return g_gfx.should_close; }
void Raylib_setTargetFPS(double fps) { g_gfx.target_fps = fps > 1.0 ? fps : 60.0; }
double Raylib_getScreenWidth(void) { return (double)(g_gfx.width > 0 ? g_gfx.width : 800); }
double Raylib_getScreenHeight(void) { return (double)(g_gfx.height > 0 ? g_gfx.height : 450); }
double Raylib_getFrameTime(void) { return g_gfx.dt > 0.0 ? g_gfx.dt : (1.0 / 60.0); }
double Raylib_getFPS(void) { return g_gfx.fps > 0.0 ? g_gfx.fps : 60.0; }
double Raylib_getTime(void) {
  if (!g_gfx.ready) return 0.0;
  return g_gfx.headless ? ((double)g_gfx.frame_count * g_gfx.dt) : (tl_gfx_now_sec() - g_gfx.start_time);
}
void* Raylib_getCanvas(void) { return NULL; }
void* Raylib_getContext(void) { return NULL; }

void Raylib_beginDrawing(void) {
  if (!g_gfx.ready) Raylib_initWindow(800.0, 450.0, "TypeLang Raylib");
  g_gfx.in_drawing = true;
  g_gfx.drew_this_frame = true;
  g_gfx.cam_active = false;
  tl_gfx_reset_clip();
}

void Raylib_endDrawing(void) {
  g_gfx.cam_active = false;
  tl_gfx_reset_clip();
  g_gfx.in_drawing = false;
  tl_gfx_present_native();
  tl_gfx_save_ppm_if_requested();
}

void Raylib_clearBackground(const char* color) {
  tl_raw_clear(tl_parse_color(color ? color : "#0f172a"));
}

void Raylib_runLoop(void* callback) {
  if (!callback) return;
  if (!g_gfx.ready) Raylib_initWindow(800.0, 450.0, "TypeLang");
  g_gfx.in_loop = true;
  int max_hl = 1;
  const char* hl_frames = getenv("TL_HEADLESS_FRAMES");
  if (hl_frames && hl_frames[0]) {
    int n = atoi(hl_frames);
    if (n >= 1) max_hl = n;
  }
  int iter = 0;
  while (!g_gfx.should_close) {
    if (g_gfx.headless && iter >= max_hl) break;
    g_gfx.drew_this_frame = false;
    tl_gfx_begin_frame_input();
    invoke_closure_vec(callback, 0, NULL);
    if (!g_gfx.drew_this_frame) {
      tl_gfx_present_native();
      tl_gfx_save_ppm_if_requested();
    }
    tl_gfx_step_clock();
    iter++;
  }
  g_gfx.in_loop = false;
}

void Raylib_beginMode2D(double ox, double oy, double tx, double ty, double rotation, double zoom) {
  g_gfx.cam_active = true;
  g_gfx.cam_ox = ox;
  g_gfx.cam_oy = oy;
  g_gfx.cam_tx = tx;
  g_gfx.cam_ty = ty;
  g_gfx.cam_rot = rotation * (M_PI / 180.0);
  g_gfx.cam_zoom = zoom != 0.0 ? zoom : 1.0;
}

void Raylib_endMode2D(void) { g_gfx.cam_active = false; }

void Raylib_drawPixel(double x, double y, const char* color) {
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  tl_gfx_blend_px((int)floor(sx + 0.5), (int)floor(sy + 0.5), tl_parse_color(color));
}

void Raylib_drawLine(double x1, double y1, double x2, double y2, const char* color) {
  double sx1, sy1, sx2, sy2;
  tl_gfx_xform(x1, y1, &sx1, &sy1);
  tl_gfx_xform(x2, y2, &sx2, &sy2);
  tl_raw_line_thick(sx1, sy1, sx2, sy2, 1.0, tl_parse_color(color));
}

void Raylib_drawLineEx(double x1, double y1, double x2, double y2, double thick, const char* color) {
  double sx1, sy1, sx2, sy2;
  tl_gfx_xform(x1, y1, &sx1, &sy1);
  tl_gfx_xform(x2, y2, &sx2, &sy2);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  tl_raw_line_thick(sx1, sy1, sx2, sy2, thick * z, tl_parse_color(color));
}

void Raylib_drawRectangle(double x, double y, double w, double h, const char* color) {
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  tl_raw_fill_rect(sx, sy, w * z, h * z, tl_parse_color(color));
}

void Raylib_drawRectangleLines(double x, double y, double w, double h, const char* color) {
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  tl_raw_stroke_rect(sx, sy, w * z, h * z, 1.0, tl_parse_color(color));
}

void Raylib_drawRectangleRounded(double x, double y, double w, double h, double roundness, const char* color) {
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double rw = w * z, rh = h * z;
  double rad = (roundness <= 1.0) ? (roundness * 0.5 * (rw < rh ? rw : rh)) : (roundness * z);
  tl_raw_fill_rounded_rect(sx, sy, rw, rh, rad, tl_parse_color(color));
}

void Raylib_drawRectangleRoundedLines(double x, double y, double w, double h, double roundness, double thick, const char* color) {
  (void)roundness;
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  tl_raw_stroke_rect(sx, sy, w * z, h * z, thick * z, tl_parse_color(color));
}

void Raylib_drawRectangleGradientV(double x, double y, double w, double h, const char* top, const char* bottom) {
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double rw = w * z, rh = h * z;
  TLRColor ct = tl_parse_color(top), cb = tl_parse_color(bottom);
  int x0 = (int)floor(sx), y0 = (int)floor(sy);
  int x1 = (int)ceil(sx + rw), y1 = (int)ceil(sy + rh);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  double denom = rh > 1.0 ? rh : 1.0;
  for (int py = y0; py < y1; py++) {
    double t = ((double)py - sy) / denom;
    if (t < 0.0) t = 0.0; else if (t > 1.0) t = 1.0;
    TLRColor c = {
      tl_clamp_u8(ct.r + (cb.r - ct.r) * t),
      tl_clamp_u8(ct.g + (cb.g - ct.g) * t),
      tl_clamp_u8(ct.b + (cb.b - ct.b) * t),
      tl_clamp_u8(ct.a + (cb.a - ct.a) * t)
    };
    if (c.a == 255u) {
      uint32_t px = 0xFF000000u | ((uint32_t)c.r << 16) | ((uint32_t)c.g << 8) | (uint32_t)c.b;
      uint32_t* row = g_gfx.fb + (size_t)py * (size_t)g_gfx.width;
      for (int px_i = x0; px_i < x1; px_i++) row[px_i] = px;
    } else {
      for (int px_i = x0; px_i < x1; px_i++) tl_gfx_blend_px(px_i, py, c);
    }
  }
}

void Raylib_drawRectangleGradientH(double x, double y, double w, double h, const char* left, const char* right) {
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double rw = w * z, rh = h * z;
  TLRColor cl = tl_parse_color(left), cr = tl_parse_color(right);
  int x0 = (int)floor(sx), y0 = (int)floor(sy);
  int x1 = (int)ceil(sx + rw), y1 = (int)ceil(sy + rh);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  double denom = rw > 1.0 ? rw : 1.0;
  for (int px_i = x0; px_i < x1; px_i++) {
    double t = ((double)px_i - sx) / denom;
    if (t < 0.0) t = 0.0; else if (t > 1.0) t = 1.0;
    TLRColor c = {
      tl_clamp_u8(cl.r + (cr.r - cl.r) * t),
      tl_clamp_u8(cl.g + (cr.g - cl.g) * t),
      tl_clamp_u8(cl.b + (cr.b - cl.b) * t),
      tl_clamp_u8(cl.a + (cr.a - cl.a) * t)
    };
    for (int py = y0; py < y1; py++) tl_gfx_blend_px(px_i, py, c);
  }
}

void Raylib_drawCircle(double cx, double cy, double radius, const char* color) {
  double sx, sy;
  tl_gfx_xform(cx, cy, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  tl_raw_fill_circle(sx, sy, radius * z, tl_parse_color(color));
}

void Raylib_drawCircleLines(double cx, double cy, double radius, const char* color) {
  double sx, sy;
  tl_gfx_xform(cx, cy, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  tl_raw_stroke_circle(sx, sy, radius * z, tl_parse_color(color));
}

void Raylib_drawCircleGradient(double cx, double cy, double radius, const char* inner, const char* outer) {
  double sx, sy;
  tl_gfx_xform(cx, cy, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double rad = radius * z;
  if (rad <= 0.0) return;
  TLRColor ci = tl_parse_color(inner), co = tl_parse_color(outer);
  int x0 = (int)floor(sx - rad), y0 = (int)floor(sy - rad);
  int x1 = (int)ceil(sx + rad), y1 = (int)ceil(sy + rad);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  double r2 = rad * rad;
  for (int y = y0; y < y1; y++) {
    double dy = (double)y + 0.5 - sy;
    for (int x = x0; x < x1; x++) {
      double dx = (double)x + 0.5 - sx;
      double d2 = dx * dx + dy * dy;
      if (d2 <= r2) {
        double t = sqrt(d2) / rad;
        TLRColor c = {
          tl_clamp_u8(ci.r + (co.r - ci.r) * t),
          tl_clamp_u8(ci.g + (co.g - ci.g) * t),
          tl_clamp_u8(ci.b + (co.b - ci.b) * t),
          tl_clamp_u8(ci.a + (co.a - ci.a) * t)
        };
        tl_gfx_blend_px(x, y, c);
      }
    }
  }
}

void Raylib_drawEllipse(double cx, double cy, double rx, double ry, const char* color) {
  double sx, sy;
  tl_gfx_xform(cx, cy, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double arx = rx * z, ary = ry * z;
  if (arx <= 0.0 || ary <= 0.0) return;
  TLRColor c = tl_parse_color(color);
  int x0 = (int)floor(sx - arx), y0 = (int)floor(sy - ary);
  int x1 = (int)ceil(sx + arx), y1 = (int)ceil(sy + ary);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  for (int y = y0; y < y1; y++) {
    double dy = ((double)y + 0.5 - sy) / ary;
    for (int x = x0; x < x1; x++) {
      double dx = ((double)x + 0.5 - sx) / arx;
      if (dx * dx + dy * dy <= 1.0) tl_gfx_blend_px(x, y, c);
    }
  }
}

void Raylib_drawRing(double cx, double cy, double innerR, double outerR, double startAngle, double endAngle, const char* color) {
  double sx, sy;
  tl_gfx_xform(cx, cy, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double ri = innerR * z, ro = outerR * z;
  if (ro <= 0.0 || ro <= ri) return;
  TLRColor c = tl_parse_color(color);
  int x0 = (int)floor(sx - ro), y0 = (int)floor(sy - ro);
  int x1 = (int)ceil(sx + ro), y1 = (int)ceil(sy + ro);
  if (x0 < g_gfx.clip_x0) x0 = g_gfx.clip_x0;
  if (y0 < g_gfx.clip_y0) y0 = g_gfx.clip_y0;
  if (x1 > g_gfx.clip_x1) x1 = g_gfx.clip_x1;
  if (y1 > g_gfx.clip_y1) y1 = g_gfx.clip_y1;
  double ri2 = ri * ri, ro2 = ro * ro;
  bool full = fabs(endAngle - startAngle) >= 359.9;
  for (int y = y0; y < y1; y++) {
    double dy = (double)y + 0.5 - sy;
    for (int x = x0; x < x1; x++) {
      double dx = (double)x + 0.5 - sx;
      double d2 = dx * dx + dy * dy;
      if (d2 >= ri2 && d2 <= ro2) {
        if (!full) {
          double ang = atan2(dy, dx) * (180.0 / M_PI);
          double s = startAngle, e = endAngle;
          while (ang < s) ang += 360.0;
          if (ang > e && ang - 360.0 < s) continue;
        }
        tl_gfx_blend_px(x, y, c);
      }
    }
  }
}

void Raylib_drawTriangle(double x1, double y1, double x2, double y2, double x3, double y3, const char* color) {
  double sx1, sy1, sx2, sy2, sx3, sy3;
  tl_gfx_xform(x1, y1, &sx1, &sy1);
  tl_gfx_xform(x2, y2, &sx2, &sy2);
  tl_gfx_xform(x3, y3, &sx3, &sy3);
  tl_gfx_fill_triangle(sx1, sy1, sx2, sy2, sx3, sy3, tl_parse_color(color));
}

void Raylib_drawTriangleLines(double x1, double y1, double x2, double y2, double x3, double y3, const char* color) {
  Raylib_drawLine(x1, y1, x2, y2, color);
  Raylib_drawLine(x2, y2, x3, y3, color);
  Raylib_drawLine(x3, y3, x1, y1, color);
}

void Raylib_drawPoly(double cx, double cy, double sides, double radius, double rotation, const char* color) {
  int n = (int)sides;
  if (n < 3) n = 3;
  if (n > 64) n = 64;
  double sx, sy;
  tl_gfx_xform(cx, cy, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double rad = radius * z;
  double rot = rotation * (M_PI / 180.0) + (g_gfx.cam_active ? g_gfx.cam_rot : 0.0);
  TLRColor c = tl_parse_color(color);
  double vx[64], vy[64];
  for (int i = 0; i < n; i++) {
    double a = rot + ((double)i / (double)n) * 2.0 * M_PI;
    vx[i] = sx + cos(a) * rad;
    vy[i] = sy + sin(a) * rad;
  }
  for (int i = 1; i + 1 < n; i++) {
    tl_gfx_fill_triangle(vx[0], vy[0], vx[i], vy[i], vx[i + 1], vy[i + 1], c);
  }
}

void Raylib_drawPolyLines(double cx, double cy, double sides, double radius, double rotation, const char* color) {
  int n = (int)sides;
  if (n < 3) n = 3;
  if (n > 64) n = 64;
  double sx, sy;
  tl_gfx_xform(cx, cy, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  double rad = radius * z;
  double rot = rotation * (M_PI / 180.0) + (g_gfx.cam_active ? g_gfx.cam_rot : 0.0);
  TLRColor c = tl_parse_color(color);
  for (int i = 0; i < n; i++) {
    double a1 = rot + ((double)i / (double)n) * 2.0 * M_PI;
    double a2 = rot + ((double)((i + 1) % n) / (double)n) * 2.0 * M_PI;
    tl_raw_line_thick(sx + cos(a1) * rad, sy + sin(a1) * rad,
                      sx + cos(a2) * rad, sy + sin(a2) * rad, 1.2, c);
  }
}

void Raylib_drawGrid(double slices, double spacing, const char* color) {
  (void)slices;
  double step = spacing > 2.0 ? spacing : 24.0;
  TLRColor c = tl_parse_color(color ? color : "rgba(148,163,184,0.14)");
  for (double x = 0.0; x < (double)g_gfx.width; x += step) {
    tl_raw_line_thick(x, 0.0, x, (double)g_gfx.height, 1.0, c);
  }
  for (double y = 0.0; y < (double)g_gfx.height; y += step) {
    tl_raw_line_thick(0.0, y, (double)g_gfx.width, y, 1.0, c);
  }
}

void Raylib_drawText(const char* text, double x, double y, double fontSize, const char* color) {
  double sx, sy;
  tl_gfx_xform(x, y, &sx, &sy);
  double z = g_gfx.cam_active ? g_gfx.cam_zoom : 1.0;
  tl_raw_draw_text(text, sx, sy, fontSize * z, tl_parse_color(color ? color : "#ffffff"));
}

void Raylib_drawTextEx(const char* text, double x, double y, double fontSize, const char* fontFamily, const char* color) {
  (void)fontFamily;
  Raylib_drawText(text, x, y, fontSize, color);
}

double Raylib_measureText(const char* text, double fontSize) {
  return tl_raw_measure_text(text, fontSize);
}

void Raylib_drawFPS(double x, double y) {
  char buf[32];
  snprintf(buf, sizeof(buf), "%d FPS", (int)(g_gfx.fps + 0.5));
  tl_raw_draw_text(buf, x, y, 14.0, tl_parse_color("#22c55e"));
}

bool Raylib_isKeyDown(double key) {
  int k = (int)key;
  return (k >= 0 && k < TL_MAX_KEY) ? (g_gfx.key_down[k] != 0u) : false;
}
bool Raylib_isKeyPressed(double key) {
  int k = (int)key;
  return (k >= 0 && k < TL_MAX_KEY) ? (g_gfx.key_down[k] != 0u && g_gfx.key_prev[k] == 0u) : false;
}
bool Raylib_isKeyReleased(double key) {
  int k = (int)key;
  return (k >= 0 && k < TL_MAX_KEY) ? (g_gfx.key_down[k] == 0u && g_gfx.key_prev[k] != 0u) : false;
}
double Raylib_getKeyPressed(void) {
  if (g_gfx.key_q_len <= 0) return 0.0;
  int k = g_gfx.key_queue[0];
  memmove(&g_gfx.key_queue[0], &g_gfx.key_queue[1], (size_t)(g_gfx.key_q_len - 1) * sizeof(int));
  g_gfx.key_q_len--;
  return (double)k;
}
char* Raylib_getCharPressed(void) {
  if (g_gfx.char_q_len <= 0) return tl_gfx_strdup_malloc("");
  char buf[2] = { g_gfx.char_queue[0], '\0' };
  memmove(&g_gfx.char_queue[0], &g_gfx.char_queue[1], (size_t)(g_gfx.char_q_len - 1));
  g_gfx.char_q_len--;
  return tl_gfx_strdup_malloc(buf);
}

bool Raylib_isMouseButtonDown(double btn) {
  int b = (int)btn;
  return (b >= 0 && b < 8) ? (g_gfx.mouse_down[b] != 0u) : false;
}
bool Raylib_isMouseButtonPressed(double btn) {
  int b = (int)btn;
  return (b >= 0 && b < 8) ? (g_gfx.mouse_down[b] != 0u && g_gfx.mouse_prev[b] == 0u) : false;
}
bool Raylib_isMouseButtonReleased(double btn) {
  int b = (int)btn;
  return (b >= 0 && b < 8) ? (g_gfx.mouse_down[b] == 0u && g_gfx.mouse_prev[b] != 0u) : false;
}
double Raylib_getMouseX(void) { return g_gfx.mouse_x; }
double Raylib_getMouseY(void) { return g_gfx.mouse_y; }
double Raylib_getMouseDeltaX(void) { return g_gfx.mouse_x - g_gfx.mouse_px; }
double Raylib_getMouseDeltaY(void) { return g_gfx.mouse_y - g_gfx.mouse_py; }
double Raylib_getMouseWheelMove(void) { return g_gfx.wheel_move; }

bool Raylib_checkCollisionRecs(double x1, double y1, double w1, double h1, double x2, double y2, double w2, double h2) {
  return x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2;
}
bool Raylib_checkCollisionCircles(double x1, double y1, double r1, double x2, double y2, double r2) {
  double dx = x2 - x1, dy = y2 - y1;
  return dx * dx + dy * dy <= (r1 + r2) * (r1 + r2);
}
bool Raylib_checkCollisionCircleRec(double cx, double cy, double r, double rx, double ry, double rw, double rh) {
  double nx = cx < rx ? rx : (cx > rx + rw ? rx + rw : cx);
  double ny = cy < ry ? ry : (cy > ry + rh ? ry + rh : cy);
  double dx = cx - nx, dy = cy - ny;
  return dx * dx + dy * dy <= r * r;
}
bool Raylib_checkCollisionPointRec(double px, double py, double rx, double ry, double rw, double rh) {
  return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
}
bool Raylib_checkCollisionPointCircle(double px, double py, double cx, double cy, double r) {
  double dx = px - cx, dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}
void Raylib_playSound(double freq, double duration, const char* waveType, double volume) {
  (void)freq; (void)duration; (void)waveType; (void)volume;
}

/* --- ImGui Immediate-Mode UI Implementation --- */

typedef struct {
  TLRColor win_bg, title_bg, border, text, text_dim, accent, frame_bg, frame_hover, btn, btn_hover, sep;
} TLGuiTheme;

static TLGuiTheme tl_gui_theme_colors(void) {
  if (strcmp(g_gfx.theme, "light") == 0) {
    TLGuiTheme t = {
      {244,246,250,245}, {226,232,240,255}, {148,163,184,220},
      {15,23,42,255}, {100,116,139,255}, {79,70,229,255},
      {226,232,240,255}, {203,213,225,255}, {99,102,241,255}, {79,70,229,255}, {203,213,225,255}
    };
    return t;
  }
  if (strcmp(g_gfx.theme, "dark") == 0) {
    TLGuiTheme t = {
      {20,22,28,238}, {32,36,46,255}, {68,76,92,220},
      {236,240,248,255}, {148,163,184,255}, {56,189,248,255},
      {38,42,54,255}, {52,58,74,255}, {51,65,85,255}, {71,85,105,255}, {56,64,82,255}
    };
    return t;
  }
  if (strcmp(g_gfx.theme, "classic") == 0) {
    TLGuiTheme t = {
      {26,28,44,235}, {52,56,102,255}, {99,102,160,210},
      {238,242,255,255}, {165,180,220,255}, {129,140,248,255},
      {44,48,76,255}, {62,68,108,255}, {68,74,124,255}, {88,96,158,255}, {78,84,132,255}
    };
    return t;
  }
  /* default: indigo */
  TLGuiTheme t = {
    {15,23,42,232}, {30,41,59,248}, {99,102,241,180},
    {241,245,249,255}, {148,163,184,255}, {99,102,241,255},
    {30,41,59,240}, {51,65,85,250}, {79,70,229,235}, {99,102,241,255}, {51,65,85,210}
  };
  return t;
}

static TLGuiWidgetState* tl_gui_get_widget(const char* label) {
  const char* l = label ? label : "";
  const char* wname = (g_gfx.ig_cur_win >= 0 && g_gfx.ig_cur_win < g_gfx.ig_win_count)
    ? g_gfx.ig_wins[g_gfx.ig_cur_win].title : "";
  char key[128];
  snprintf(key, sizeof(key), "%.60s::%.60s", wname, l);
  for (int i = 0; i < g_gfx.ig_widget_count; i++) {
    if (strcmp(g_gfx.ig_widgets[i].key, key) == 0) return &g_gfx.ig_widgets[i];
  }
  int slot = g_gfx.ig_widget_count < TL_MAX_GUI_WIDGETS ? g_gfx.ig_widget_count++ : (TL_MAX_GUI_WIDGETS - 1);
  memset(&g_gfx.ig_widgets[slot], 0, sizeof(TLGuiWidgetState));
  tl_gfx_copy_str(g_gfx.ig_widgets[slot].key, sizeof(g_gfx.ig_widgets[slot].key), key);
  return &g_gfx.ig_widgets[slot];
}

static bool tl_gui_pt_in(double rx, double ry, double rw, double rh) {
  return g_gfx.mouse_x >= rx && g_gfx.mouse_x <= rx + rw &&
         g_gfx.mouse_y >= ry && g_gfx.mouse_y <= ry + rh;
}

static void tl_gui_alloc_item(double want_w, double want_h, double* ox, double* oy, double* ow) {
  TLGuiWinState* win = &g_gfx.ig_wins[g_gfx.ig_cur_win];
  double content_x0 = win->x + 10.0 + g_gfx.ig_indent;
  double content_w = win->w - 20.0 - g_gfx.ig_indent;
  if (content_w < 40.0) content_w = 40.0;
  double col_w = (g_gfx.ig_cols > 1) ? ((content_w - (double)(g_gfx.ig_cols - 1) * 6.0) / (double)g_gfx.ig_cols) : content_w;
  double col_x0 = content_x0 + (double)g_gfx.ig_col_idx * (col_w + 6.0);
  double w = (want_w > 0.0 && want_w < col_w) ? want_w : col_w;
  double x = col_x0;
  double y = g_gfx.ig_cur_y;
  if (g_gfx.ig_same_line) {
    x = g_gfx.ig_last_x + g_gfx.ig_last_w + g_gfx.ig_same_line_spacing;
    y = g_gfx.ig_last_y;
    g_gfx.ig_same_line = false;
    if (want_w <= 0.0 && x + w > col_x0 + col_w) {
      w = (col_x0 + col_w) - x;
      if (w < 20.0) w = 20.0;
    }
  }
  *ox = x; *oy = y; *ow = w;
  g_gfx.ig_last_x = x;
  g_gfx.ig_last_y = y;
  g_gfx.ig_last_w = w;
  g_gfx.ig_last_h = want_h;
  double next_y = y + want_h + 4.0;
  if (next_y > g_gfx.ig_cur_y) g_gfx.ig_cur_y = next_y;
  if (next_y > g_gfx.ig_col_max_y) g_gfx.ig_col_max_y = next_y;
}

static size_t tl_extract_items(void* items, char out[16][64]) {
  size_t cnt = 0;
  size_t alen = items ? array_len_u(items) : 0u;
  if (alen > 16u) alen = 16u;
  for (size_t i = 0; i < alen; i++) {
    const char* s = _tl_any_to_string(array_get_idx(items, i));
    tl_gfx_copy_str(out[cnt], 64u, s);
    cnt++;
  }
  return cnt;
}

void ImGui_init(double width, double height, const char* title) {
  tl_gfx_init_common(width, height, title ? title : "TypeLang ImGui", "ImGui");
}

void ImGui_newFrame(void) {
  if (!g_gfx.ready) Raylib_initWindow(800.0, 500.0, "TypeLang ImGui");
  g_gfx.ig_has_window = false;
  g_gfx.ig_win_open = false;
  g_gfx.ig_cur_win = -1;
  g_gfx.ig_capture_mouse = false;
  g_gfx.ig_capture_kbd = false;
  g_gfx.ig_last_hovered = false;
  for (int i = 0; i < g_gfx.ig_widget_count; i++) {
    if (g_gfx.ig_widgets[i].focused) g_gfx.ig_capture_kbd = true;
  }
}

bool ImGui_begin(const char* title, double x, double y, double w, double h) {
  if (!g_gfx.ready) Raylib_initWindow(800.0, 500.0, title ? title : "ImGui");
  const char* t = (title && title[0]) ? title : "Window";
  int idx = -1;
  for (int i = 0; i < g_gfx.ig_win_count; i++) {
    if (strcmp(g_gfx.ig_wins[i].title, t) == 0) { idx = i; break; }
  }
  if (idx < 0) {
    idx = g_gfx.ig_win_count < TL_MAX_GUI_WINS ? g_gfx.ig_win_count++ : (TL_MAX_GUI_WINS - 1);
    TLGuiWinState* nw = &g_gfx.ig_wins[idx];
    memset(nw, 0, sizeof(*nw));
    tl_gfx_copy_str(nw->title, sizeof(nw->title), t);
    nw->x = x; nw->y = y; nw->w = w > 60.0 ? w : 260.0; nw->h = h > 40.0 ? h : 260.0;
    nw->initialized = true;
  } else {
    g_gfx.ig_wins[idx].w = w > 60.0 ? w : g_gfx.ig_wins[idx].w;
    g_gfx.ig_wins[idx].h = h > 40.0 ? h : g_gfx.ig_wins[idx].h;
  }
  TLGuiWinState* win = &g_gfx.ig_wins[idx];
  /* Titlebar drag / collapse */
  double tb_h = 24.0;
  if (tl_gui_pt_in(win->x, win->y, win->w, win->collapsed ? tb_h : win->h)) {
    g_gfx.ig_capture_mouse = true;
  }
  if (tl_gui_pt_in(win->x + win->w - 22.0, win->y + 2.0, 18.0, 20.0) && Raylib_isMouseButtonPressed(0.0)) {
    win->collapsed = !win->collapsed;
  } else if (tl_gui_pt_in(win->x, win->y, win->w, tb_h) && Raylib_isMouseButtonPressed(0.0)) {
    win->dragging = true;
    win->drag_ox = g_gfx.mouse_x - win->x;
    win->drag_oy = g_gfx.mouse_y - win->y;
  }
  if (win->dragging) {
    if (Raylib_isMouseButtonDown(0.0)) {
      win->x = g_gfx.mouse_x - win->drag_ox;
      win->y = g_gfx.mouse_y - win->drag_oy;
    } else {
      win->dragging = false;
    }
  }

  g_gfx.ig_has_window = true;
  g_gfx.ig_cur_win = idx;
  g_gfx.ig_win_open = !win->collapsed;
  g_gfx.ig_indent = 0.0;
  g_gfx.ig_cols = 1;
  g_gfx.ig_col_idx = 0;
  g_gfx.ig_same_line = false;
  g_gfx.ig_cur_x = win->x + 10.0;
  g_gfx.ig_cur_y = win->y + tb_h + 8.0;
  g_gfx.ig_col_start_y = g_gfx.ig_cur_y;
  g_gfx.ig_col_max_y = g_gfx.ig_cur_y;

  TLGuiTheme th = tl_gui_theme_colors();
  double draw_h = win->collapsed ? tb_h : win->h;
  tl_raw_fill_rounded_rect(win->x, win->y, win->w, draw_h, 6.0, th.win_bg);
  tl_raw_fill_rect(win->x + 1.0, win->y + 1.0, win->w - 2.0, tb_h, th.title_bg);
  tl_raw_stroke_rect(win->x, win->y, win->w, draw_h, 1.0, th.border);
  tl_raw_draw_text(win->title, win->x + 10.0, win->y + 7.0, 10.0, th.text);
  tl_raw_draw_text(win->collapsed ? "+" : "-", win->x + win->w - 16.0, win->y + 7.0, 10.0, th.text_dim);

  if (g_gfx.ig_win_open) {
    g_gfx.clip_x0 = (int)floor(win->x + 2.0);
    g_gfx.clip_y0 = (int)floor(win->y + tb_h + 2.0);
    g_gfx.clip_x1 = (int)ceil(win->x + win->w - 2.0);
    g_gfx.clip_y1 = (int)ceil(win->y + win->h - 2.0);
    if (g_gfx.clip_x0 < 0) g_gfx.clip_x0 = 0;
    if (g_gfx.clip_y0 < 0) g_gfx.clip_y0 = 0;
    if (g_gfx.clip_x1 > g_gfx.width) g_gfx.clip_x1 = g_gfx.width;
    if (g_gfx.clip_y1 > g_gfx.height) g_gfx.clip_y1 = g_gfx.height;
  }
  return g_gfx.ig_win_open;
}

void ImGui_end(void) {
  tl_gfx_reset_clip();
  g_gfx.ig_has_window = false;
  g_gfx.ig_win_open = false;
  g_gfx.ig_cur_win = -1;
}

void ImGui_render(void) {
  tl_gfx_reset_clip();
  if (g_gfx.ig_popup.in_use) {
    TLGuiTheme th = tl_gui_theme_colors();
    if (g_gfx.ig_popup.kind == 1) {
      double ph = (double)g_gfx.ig_popup.count * 20.0 + 4.0;
      tl_raw_fill_rect(g_gfx.ig_popup.x, g_gfx.ig_popup.y, g_gfx.ig_popup.w, ph, th.win_bg);
      tl_raw_stroke_rect(g_gfx.ig_popup.x, g_gfx.ig_popup.y, g_gfx.ig_popup.w, ph, 1.0, th.accent);
      for (int i = 0; i < g_gfx.ig_popup.count; i++) {
        double iy = g_gfx.ig_popup.y + 2.0 + (double)i * 20.0;
        bool hov = tl_gui_pt_in(g_gfx.ig_popup.x + 2.0, iy, g_gfx.ig_popup.w - 4.0, 18.0);
        if (i == g_gfx.ig_popup.selected || hov) {
          tl_raw_fill_rect(g_gfx.ig_popup.x + 2.0, iy, g_gfx.ig_popup.w - 4.0, 18.0, hov ? th.accent : th.frame_hover);
        }
        tl_raw_draw_text(g_gfx.ig_popup.items[i], g_gfx.ig_popup.x + 6.0, iy + 5.0, 9.0, th.text);
      }
    }
    g_gfx.ig_popup.in_use = false;
  }
  if (!g_gfx.in_drawing) {
    g_gfx.drew_this_frame = true;
    tl_gfx_present_native();
    tl_gfx_save_ppm_if_requested();
  }
}

void ImGui_runLoop(void* callback) { Raylib_runLoop(callback); }
void ImGui_setTheme(const char* name) { tl_gfx_copy_str(g_gfx.theme, sizeof(g_gfx.theme), (name && name[0]) ? name : "indigo"); }
char* ImGui_getTheme(void) { return tl_gfx_strdup_malloc(g_gfx.theme[0] ? g_gfx.theme : "indigo"); }
bool ImGui_wantCaptureMouse(void) { return g_gfx.ig_capture_mouse; }
bool ImGui_wantCaptureKeyboard(void) { return g_gfx.ig_capture_kbd; }
bool ImGui_isItemHovered(void) { return g_gfx.ig_last_hovered; }

void ImGui_sameLine(double spacing) {
  g_gfx.ig_same_line = true;
  g_gfx.ig_same_line_spacing = spacing >= 0.0 ? spacing : 8.0;
}
void ImGui_spacing(double height) {
  g_gfx.ig_same_line = false;
  g_gfx.ig_cur_y += (height >= 0.0 ? height : 6.0);
}
void ImGui_indent(double amount) { g_gfx.ig_indent += (amount > 0.0 ? amount : 14.0); }
void ImGui_unindent(double amount) {
  g_gfx.ig_indent -= (amount > 0.0 ? amount : 14.0);
  if (g_gfx.ig_indent < 0.0) g_gfx.ig_indent = 0.0;
}
void ImGui_columns(double count) {
  int c = (int)count;
  if (c < 1) c = 1;
  if (c > 8) c = 8;
  g_gfx.ig_cols = c;
  g_gfx.ig_col_idx = 0;
  g_gfx.ig_col_start_y = g_gfx.ig_cur_y;
  g_gfx.ig_col_max_y = g_gfx.ig_cur_y;
  g_gfx.ig_same_line = false;
}
void ImGui_nextColumn(void) {
  if (g_gfx.ig_cols <= 1) return;
  g_gfx.ig_same_line = false;
  g_gfx.ig_col_idx++;
  if (g_gfx.ig_col_idx >= g_gfx.ig_cols) {
    g_gfx.ig_col_idx = 0;
    g_gfx.ig_cur_y = g_gfx.ig_col_max_y;
    g_gfx.ig_col_start_y = g_gfx.ig_cur_y;
  } else {
    g_gfx.ig_cur_y = g_gfx.ig_col_start_y;
  }
}
void ImGui_separator(void) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  g_gfx.ig_same_line = false;
  tl_gui_alloc_item(0.0, 4.0, &x, &y, &w);
  tl_raw_fill_rect(x, y + 1.0, w, 1.0, th.sep);
}

void ImGui_text(const char* txt) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 14.0, &x, &y, &w);
  tl_raw_draw_text(txt ? txt : "", x, y + 2.0, 9.0, th.text);
}

void ImGui_textColored(const char* txt, const char* color) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  double x, y, w;
  tl_gui_alloc_item(0.0, 14.0, &x, &y, &w);
  tl_raw_draw_text(txt ? txt : "", x, y + 2.0, 9.0, tl_parse_color(color ? color : "#ffffff"));
}

void ImGui_textDisabled(const char* txt) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 14.0, &x, &y, &w);
  tl_raw_draw_text(txt ? txt : "", x, y + 2.0, 9.0, th.text_dim);
}

void ImGui_textWrapped(const char* txt) { ImGui_text(txt); }

void ImGui_bulletText(const char* txt) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 14.0, &x, &y, &w);
  tl_raw_fill_circle(x + 4.0, y + 6.0, 2.0, th.accent);
  tl_raw_draw_text(txt ? txt : "", x + 12.0, y + 2.0, 9.0, th.text);
}

void ImGui_labelText(const char* label, const char* value) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 14.0, &x, &y, &w);
  tl_raw_draw_text(label ? label : "", x, y + 2.0, 9.0, th.text_dim);
  tl_raw_draw_text(value ? value : "", x + w * 0.48, y + 2.0, 9.0, th.text);
}

void ImGui_progressBar(double fraction, const char* overlay) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 16.0, &x, &y, &w);
  double f = fraction < 0.0 ? 0.0 : (fraction > 1.0 ? 1.0 : fraction);
  tl_raw_fill_rect(x, y, w, 16.0, th.frame_bg);
  tl_raw_fill_rect(x + 1.0, y + 1.0, (w - 2.0) * f, 14.0, th.accent);
  char buf[32];
  const char* ov = (overlay && overlay[0]) ? overlay : (snprintf(buf, sizeof(buf), "%d%%", (int)(f * 100.0 + 0.5)), buf);
  tl_raw_draw_text(ov, x + w * 0.42, y + 3.0, 9.0, th.text);
}

static bool tl_gui_button_impl(const char* label, double h, bool custom, TLRColor bg) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return false;
  TLGuiTheme th = tl_gui_theme_colors();
  const char* lbl = label ? label : "";
  double tw = tl_raw_measure_text(lbl, 9.0) + 18.0;
  double x, y, w;
  tl_gui_alloc_item(tw, h, &x, &y, &w);
  bool hov = tl_gui_pt_in(x, y, w, h);
  g_gfx.ig_last_hovered = hov;
  TLRColor fill = custom ? bg : (hov ? th.btn_hover : th.btn);
  tl_raw_fill_rounded_rect(x, y, w, h, 4.0, fill);
  tl_raw_draw_text(lbl, x + 8.0, y + (h - 9.0) * 0.5, 9.0, th.text);
  return hov && Raylib_isMouseButtonPressed(0.0);
}

bool ImGui_button(const char* label) {
  TLRColor unused = {0,0,0,0};
  return tl_gui_button_impl(label, 20.0, false, unused);
}
bool ImGui_smallButton(const char* label) {
  TLRColor unused = {0,0,0,0};
  return tl_gui_button_impl(label, 16.0, false, unused);
}
bool ImGui_coloredButton(const char* label, const char* color) {
  return tl_gui_button_impl(label, 20.0, true, tl_parse_color(color ? color : "#6366f1"));
}

bool ImGui_checkbox(const char* label, bool checked) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return checked;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 18.0, &x, &y, &w);
  bool hov = tl_gui_pt_in(x, y, w, 18.0);
  g_gfx.ig_last_hovered = hov;
  tl_raw_fill_rect(x, y + 1.0, 16.0, 16.0, hov ? th.frame_hover : th.frame_bg);
  tl_raw_stroke_rect(x, y + 1.0, 16.0, 16.0, 1.0, th.border);
  if (checked) tl_raw_fill_rect(x + 4.0, y + 5.0, 8.0, 8.0, th.accent);
  tl_raw_draw_text(label ? label : "", x + 22.0, y + 4.0, 9.0, th.text);
  if (hov && Raylib_isMouseButtonPressed(0.0)) return !checked;
  return checked;
}

bool ImGui_radioButton(const char* label, bool active) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return false;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 18.0, &x, &y, &w);
  bool hov = tl_gui_pt_in(x, y, w, 18.0);
  g_gfx.ig_last_hovered = hov;
  tl_raw_fill_circle(x + 8.0, y + 9.0, 7.0, hov ? th.frame_hover : th.frame_bg);
  tl_raw_stroke_circle(x + 8.0, y + 9.0, 7.0, th.border);
  if (active) tl_raw_fill_circle(x + 8.0, y + 9.0, 4.0, th.accent);
  tl_raw_draw_text(label ? label : "", x + 22.0, y + 4.0, 9.0, th.text);
  return hov && Raylib_isMouseButtonPressed(0.0);
}

static double tl_gui_slider_impl(const char* label, double value, double minVal, double maxVal, bool isInt) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return value;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 20.0, &x, &y, &w);
  double bar_w = w * 0.56;
  if (bar_w < 50.0) bar_w = w;
  bool hov = tl_gui_pt_in(x, y, bar_w, 18.0);
  g_gfx.ig_last_hovered = hov;
  double lo = minVal, hi = maxVal > minVal ? maxVal : (minVal + 1.0);
  double v = value;
  if (hov && Raylib_isMouseButtonDown(0.0)) {
    double t = (g_gfx.mouse_x - x) / bar_w;
    if (t < 0.0) t = 0.0; else if (t > 1.0) t = 1.0;
    v = lo + t * (hi - lo);
    if (isInt) v = floor(v + 0.5);
  }
  double norm = (v - lo) / (hi - lo);
  if (norm < 0.0) norm = 0.0; else if (norm > 1.0) norm = 1.0;
  tl_raw_fill_rect(x, y + 1.0, bar_w, 16.0, hov ? th.frame_hover : th.frame_bg);
  tl_raw_fill_rect(x + 2.0 + norm * (bar_w - 10.0), y + 3.0, 6.0, 12.0, th.accent);
  char val_buf[384];
  if (isInt) snprintf(val_buf, sizeof(val_buf), "%lld", (long long)llround(v));
  else snprintf(val_buf, sizeof(val_buf), "%.2f", v);
  tl_raw_draw_text(val_buf, x + 6.0, y + 5.0, 9.0, th.text);
  tl_raw_draw_text(label ? label : "", x + bar_w + 6.0, y + 5.0, 9.0, th.text);
  return v;
}

double ImGui_sliderFloat(const char* label, double value, double minVal, double maxVal) {
  return tl_gui_slider_impl(label, value, minVal, maxVal, false);
}
double ImGui_sliderInt(const char* label, double value, double minVal, double maxVal) {
  return tl_gui_slider_impl(label, value, minVal, maxVal, true);
}
double ImGui_dragFloat(const char* label, double value, double speed, double minVal, double maxVal) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return value;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 20.0, &x, &y, &w);
  double box_w = w * 0.56;
  bool hov = tl_gui_pt_in(x, y, box_w, 18.0);
  g_gfx.ig_last_hovered = hov;
  double v = value;
  if (hov && Raylib_isMouseButtonDown(0.0)) {
    v += (g_gfx.mouse_x - g_gfx.mouse_px) * (speed > 0.0 ? speed : 0.1);
    if (v < minVal) v = minVal;
    if (v > maxVal) v = maxVal;
  }
  tl_raw_fill_rect(x, y + 1.0, box_w, 16.0, hov ? th.frame_hover : th.frame_bg);
  char val_buf[384];
  snprintf(val_buf, sizeof(val_buf), "%.2f", v);
  tl_raw_draw_text(val_buf, x + 6.0, y + 5.0, 9.0, th.text);
  tl_raw_draw_text(label ? label : "", x + box_w + 6.0, y + 5.0, 9.0, th.text);
  return v;
}

char* ImGui_inputText(const char* label, const char* text) {
  const char* src = text ? text : "";
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return tl_gfx_strdup_malloc(src);
  TLGuiTheme th = tl_gui_theme_colors();
  TLGuiWidgetState* st = tl_gui_get_widget(label);
  double x, y, w;
  tl_gui_alloc_item(0.0, 20.0, &x, &y, &w);
  double box_w = w * 0.58;
  bool hov = tl_gui_pt_in(x, y, box_w, 18.0);
  g_gfx.ig_last_hovered = hov;
  if (Raylib_isMouseButtonPressed(0.0)) {
    st->focused = hov;
  }
  tl_gfx_copy_str(st->text_buf, sizeof(st->text_buf), src);
  if (st->focused) {
    g_gfx.ig_capture_kbd = true;
    size_t blen = strlen(st->text_buf);
    if (Raylib_isKeyPressed(259.0) && blen > 0u) st->text_buf[blen - 1u] = '\0';
    for (int i = 0; i < g_gfx.char_q_len && blen + 1u < TL_MAX_TEXT_BUF; i++) {
      st->text_buf[blen++] = g_gfx.char_queue[i];
      st->text_buf[blen] = '\0';
    }
    g_gfx.char_q_len = 0;
  }
  tl_raw_fill_rect(x, y + 1.0, box_w, 16.0, hov ? th.frame_hover : th.frame_bg);
  tl_raw_stroke_rect(x, y + 1.0, box_w, 16.0, 1.0, st->focused ? th.accent : th.border);
  tl_raw_draw_text(st->text_buf, x + 5.0, y + 5.0, 9.0, th.text);
  tl_raw_draw_text(label ? label : "", x + box_w + 6.0, y + 5.0, 9.0, th.text);
  return tl_gfx_strdup_malloc(st->text_buf);
}

double ImGui_combo(const char* label, double selectedIndex, void* items) {
  int sel = (int)selectedIndex;
  char names[16][64];
  size_t cnt = tl_extract_items(items, names);
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0 || cnt == 0u) return (double)sel;
  if (sel < 0 || (size_t)sel >= cnt) sel = 0;
  TLGuiTheme th = tl_gui_theme_colors();
  TLGuiWidgetState* st = tl_gui_get_widget(label);
  double x, y, w;
  tl_gui_alloc_item(0.0, 20.0, &x, &y, &w);
  double box_w = w * 0.58;
  bool hov = tl_gui_pt_in(x, y, box_w, 18.0);
  g_gfx.ig_last_hovered = hov;
  if (hov && Raylib_isMouseButtonPressed(0.0)) {
    st->combo_open = !st->combo_open;
  } else if (st->combo_open && Raylib_isMouseButtonPressed(0.0)) {
    for (size_t i = 0; i < cnt; i++) {
      double iy = y + 20.0 + (double)i * 20.0;
      if (tl_gui_pt_in(x, iy, box_w, 20.0)) { sel = (int)i; break; }
    }
    st->combo_open = false;
  }
  if (st->combo_open) {
    g_gfx.ig_popup.in_use = true;
    g_gfx.ig_popup.kind = 1;
    g_gfx.ig_popup.x = x; g_gfx.ig_popup.y = y + 19.0; g_gfx.ig_popup.w = box_w;
    g_gfx.ig_popup.selected = sel; g_gfx.ig_popup.count = (int)cnt;
    for (size_t i = 0; i < cnt; i++) tl_gfx_copy_str(g_gfx.ig_popup.items[i], sizeof(g_gfx.ig_popup.items[i]), names[i]);
  }
  tl_raw_fill_rect(x, y + 1.0, box_w, 16.0, hov ? th.frame_hover : th.frame_bg);
  tl_raw_stroke_rect(x, y + 1.0, box_w, 16.0, 1.0, th.border);
  tl_raw_draw_text(names[sel], x + 5.0, y + 5.0, 9.0, th.text);
  tl_raw_draw_text("v", x + box_w - 11.0, y + 5.0, 9.0, th.text_dim);
  tl_raw_draw_text(label ? label : "", x + box_w + 6.0, y + 5.0, 9.0, th.text);
  return (double)sel;
}

char* ImGui_colorEdit(const char* label, const char* color) {
  const char* cur = (color && color[0]) ? color : "#6366f1";
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return tl_gfx_strdup_malloc(cur);
  static const char* PAL[6] = {"#22d3ee","#818cf8","#fbbf24","#f43f5e","#34d399","#38bdf8"};
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 20.0, &x, &y, &w);
  bool hov = tl_gui_pt_in(x, y, 24.0, 18.0);
  g_gfx.ig_last_hovered = hov;
  tl_raw_fill_rect(x, y + 1.0, 22.0, 16.0, tl_parse_color(cur));
  tl_raw_stroke_rect(x, y + 1.0, 22.0, 16.0, 1.0, th.border);
  tl_raw_draw_text(label ? label : "", x + 28.0, y + 5.0, 9.0, th.text);
  if (hov && Raylib_isMouseButtonPressed(0.0)) {
    for (int i = 0; i < 6; i++) {
      if (tl_str_eq_ci(cur, PAL[i])) return tl_gfx_strdup_malloc(PAL[(i + 1) % 6]);
    }
    return tl_gfx_strdup_malloc(PAL[0]);
  }
  return tl_gfx_strdup_malloc(cur);
}

bool ImGui_collapsingHeader(const char* label, bool defaultOpen) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return defaultOpen;
  TLGuiTheme th = tl_gui_theme_colors();
  TLGuiWidgetState* st = tl_gui_get_widget(label);
  if (st->slider_val == 0.0) st->slider_val = defaultOpen ? 1.0 : -1.0;
  double x, y, w;
  tl_gui_alloc_item(0.0, 20.0, &x, &y, &w);
  bool hov = tl_gui_pt_in(x, y, w, 18.0);
  if (hov && Raylib_isMouseButtonPressed(0.0)) st->slider_val = -st->slider_val;
  bool open = st->slider_val > 0.0;
  tl_raw_fill_rect(x, y + 1.0, w, 18.0, hov ? th.frame_hover : th.frame_bg);
  tl_raw_draw_text(open ? "v" : ">", x + 5.0, y + 5.0, 9.0, th.text);
  tl_raw_draw_text(label ? label : "", x + 18.0, y + 5.0, 9.0, th.text);
  return open;
}

double ImGui_tabBar(const char* id, void* tabs, double activeIndex) {
  (void)id;
  int act = (int)activeIndex;
  char names[16][64];
  size_t cnt = tl_extract_items(tabs, names);
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0 || cnt == 0u) return (double)act;
  TLGuiTheme th = tl_gui_theme_colors();
  double x, y, w;
  tl_gui_alloc_item(0.0, 22.0, &x, &y, &w);
  double tw = w / (double)cnt;
  for (size_t i = 0; i < cnt; i++) {
    double tx = x + (double)i * tw;
    bool hov = tl_gui_pt_in(tx, y, tw - 2.0, 20.0);
    if (hov && Raylib_isMouseButtonPressed(0.0)) act = (int)i;
    bool is_act = (act == (int)i);
    tl_raw_fill_rect(tx, y + 1.0, tw - 2.0, 19.0, is_act ? th.accent : (hov ? th.frame_hover : th.frame_bg));
    tl_raw_draw_text(names[i], tx + 6.0, y + 6.0, 9.0, th.text);
  }
  return (double)act;
}

static void tl_gui_plot_impl(const char* label, void* values, double minVal, double maxVal, double height, bool bars) {
  if (!g_gfx.ig_win_open || g_gfx.ig_cur_win < 0) return;
  TLGuiTheme th = tl_gui_theme_colors();
  double ph = height > 18.0 ? height : 44.0;
  double x, y, w;
  tl_gui_alloc_item(0.0, ph + 14.0, &x, &y, &w);
  if (label && label[0]) tl_raw_draw_text(label, x, y + 1.0, 8.0, th.text_dim);
  double py = y + 12.0;
  tl_raw_fill_rect(x, py, w, ph, th.frame_bg);
  tl_raw_stroke_rect(x, py, w, ph, 1.0, th.border);
  size_t n = values ? array_len_u(values) : 0u;
  if (n >= (bars ? 1u : 2u)) {
    double span = (maxVal > minVal) ? (maxVal - minVal) : 1.0;
    double dx = w / (double)(bars ? n : (n - 1u));
    double px_prev = x, py_prev = py + ph;
    for (size_t i = 0; i < n; i++) {
      double v = _tl_unbox_double(array_get_idx(values, i));
      double norm = (v - minVal) / span;
      if (norm < 0.0) norm = 0.0; else if (norm > 1.0) norm = 1.0;
      if (bars) {
        double bh = norm * (ph - 4.0);
        tl_raw_fill_rect(x + (double)i * dx + 1.0, py + ph - 2.0 - bh, dx > 3.0 ? dx - 2.0 : dx, bh, th.accent);
      } else {
        double px_cur = x + (double)i * dx;
        double py_cur = py + ph - 2.0 - norm * (ph - 4.0);
        if (i > 0u) tl_raw_line_thick(px_prev, py_prev, px_cur, py_cur, 1.5, th.accent);
        px_prev = px_cur; py_prev = py_cur;
      }
    }
  }
}

void ImGui_plotLines(const char* label, void* values, double minVal, double maxVal, double height) {
  tl_gui_plot_impl(label, values, minVal, maxVal, height, false);
}
void ImGui_plotHistogram(const char* label, void* values, double minVal, double maxVal, double height) {
  tl_gui_plot_impl(label, values, minVal, maxVal, height, true);
}

#else /* __wasi__ freestanding headless stubs */

char* Raylib_color(double r, double g, double b, double a) {
  char buf[64];
  snprintf(buf, sizeof(buf), "rgba(%d, %d, %d, %.3f)", (int)r, (int)g, (int)b, a / 255.0);
  return tl_strdup_scoped(buf);
}
char* Raylib_rgb(double r, double g, double b) {
  char buf[64];
  snprintf(buf, sizeof(buf), "rgb(%d, %d, %d)", (int)r, (int)g, (int)b);
  return tl_strdup_scoped(buf);
}
char* Raylib_hexColor(const char* hex) { return tl_strdup_scoped(hex ? hex : "#ffffff"); }
char* Raylib_fade(const char* color, double alpha) { (void)alpha; return tl_strdup_scoped(color ? color : "#ffffff"); }
static double g_wasi_rl_w = 800.0, g_wasi_rl_h = 450.0;
void Raylib_initWindow(double w, double h, const char* t) { g_wasi_rl_w = w; g_wasi_rl_h = h; printf("[Raylib] initWindow(%d, %d, \"%s\")\n", (int)w, (int)h, t ? t : ""); }
void Raylib_closeWindow(void) {}
bool Raylib_isWindowReady(void) { return true; }
bool Raylib_windowShouldClose(void) { return true; }
void Raylib_setTargetFPS(double fps) { (void)fps; }
double Raylib_getScreenWidth(void) { return g_wasi_rl_w; }
double Raylib_getScreenHeight(void) { return g_wasi_rl_h; }
double Raylib_getFrameTime(void) { return 1.0 / 60.0; }
double Raylib_getFPS(void) { return 60.0; }
double Raylib_getTime(void) { return 0.0; }
void* Raylib_getCanvas(void) { return NULL; }
void* Raylib_getContext(void) { return NULL; }
void Raylib_beginDrawing(void) {}
void Raylib_endDrawing(void) {}
void Raylib_clearBackground(const char* c) { (void)c; }
void Raylib_runLoop(void* cb) { if (cb) invoke_closure_vec(cb, 0, NULL); }
void Raylib_beginMode2D(double ox, double oy, double tx, double ty, double r, double z) { (void)ox;(void)oy;(void)tx;(void)ty;(void)r;(void)z; }
void Raylib_endMode2D(void) {}
void Raylib_drawPixel(double x, double y, const char* c) { (void)x;(void)y;(void)c; }
void Raylib_drawLine(double x1, double y1, double x2, double y2, const char* c) { (void)x1;(void)y1;(void)x2;(void)y2;(void)c; }
void Raylib_drawLineEx(double x1, double y1, double x2, double y2, double t, const char* c) { (void)x1;(void)y1;(void)x2;(void)y2;(void)t;(void)c; }
void Raylib_drawRectangle(double x, double y, double w, double h, const char* c) { (void)x;(void)y;(void)w;(void)h;(void)c; }
void Raylib_drawRectangleLines(double x, double y, double w, double h, const char* c) { (void)x;(void)y;(void)w;(void)h;(void)c; }
void Raylib_drawRectangleRounded(double x, double y, double w, double h, double r, const char* c) { (void)x;(void)y;(void)w;(void)h;(void)r;(void)c; }
void Raylib_drawRectangleRoundedLines(double x, double y, double w, double h, double r, double t, const char* c) { (void)x;(void)y;(void)w;(void)h;(void)r;(void)t;(void)c; }
void Raylib_drawRectangleGradientV(double x, double y, double w, double h, const char* t, const char* b) { (void)x;(void)y;(void)w;(void)h;(void)t;(void)b; }
void Raylib_drawRectangleGradientH(double x, double y, double w, double h, const char* l, const char* r) { (void)x;(void)y;(void)w;(void)h;(void)l;(void)r; }
void Raylib_drawCircle(double cx, double cy, double r, const char* c) { (void)cx;(void)cy;(void)r;(void)c; }
void Raylib_drawCircleLines(double cx, double cy, double r, const char* c) { (void)cx;(void)cy;(void)r;(void)c; }
void Raylib_drawCircleGradient(double cx, double cy, double r, const char* i, const char* o) { (void)cx;(void)cy;(void)r;(void)i;(void)o; }
void Raylib_drawEllipse(double cx, double cy, double rx, double ry, const char* c) { (void)cx;(void)cy;(void)rx;(void)ry;(void)c; }
void Raylib_drawRing(double cx, double cy, double ri, double ro, double s, double e, const char* c) { (void)cx;(void)cy;(void)ri;(void)ro;(void)s;(void)e;(void)c; }
void Raylib_drawTriangle(double x1, double y1, double x2, double y2, double x3, double y3, const char* c) { (void)x1;(void)y1;(void)x2;(void)y2;(void)x3;(void)y3;(void)c; }
void Raylib_drawTriangleLines(double x1, double y1, double x2, double y2, double x3, double y3, const char* c) { (void)x1;(void)y1;(void)x2;(void)y2;(void)x3;(void)y3;(void)c; }
void Raylib_drawPoly(double cx, double cy, double s, double r, double rot, const char* c) { (void)cx;(void)cy;(void)s;(void)r;(void)rot;(void)c; }
void Raylib_drawPolyLines(double cx, double cy, double s, double r, double rot, const char* c) { (void)cx;(void)cy;(void)s;(void)r;(void)rot;(void)c; }
void Raylib_drawGrid(double s, double sp, const char* c) { (void)s;(void)sp;(void)c; }
void Raylib_drawText(const char* t, double x, double y, double sz, const char* c) { (void)t;(void)x;(void)y;(void)sz;(void)c; }
void Raylib_drawTextEx(const char* t, double x, double y, double sz, const char* f, const char* c) { (void)t;(void)x;(void)y;(void)sz;(void)f;(void)c; }
double Raylib_measureText(const char* t, double sz) { return (double)(t ? strlen(t) : 0u) * (sz > 0.0 ? sz : 14.0) * 0.6; }
void Raylib_drawFPS(double x, double y) { (void)x;(void)y; }
bool Raylib_isKeyDown(double k) { (void)k; return false; }
bool Raylib_isKeyPressed(double k) { (void)k; return false; }
bool Raylib_isKeyReleased(double k) { (void)k; return false; }
double Raylib_getKeyPressed(void) { return 0.0; }
char* Raylib_getCharPressed(void) { return tl_strdup_scoped(""); }
bool Raylib_isMouseButtonDown(double b) { (void)b; return false; }
bool Raylib_isMouseButtonPressed(double b) { (void)b; return false; }
bool Raylib_isMouseButtonReleased(double b) { (void)b; return false; }
double Raylib_getMouseX(void) { return 0.0; }
double Raylib_getMouseY(void) { return 0.0; }
double Raylib_getMouseDeltaX(void) { return 0.0; }
double Raylib_getMouseDeltaY(void) { return 0.0; }
double Raylib_getMouseWheelMove(void) { return 0.0; }
bool Raylib_checkCollisionRecs(double x1, double y1, double w1, double h1, double x2, double y2, double w2, double h2) { return x1 < x2 + w2 && x1 + w1 > x2 && y1 < y2 + h2 && y1 + h1 > y2; }
bool Raylib_checkCollisionCircles(double x1, double y1, double r1, double x2, double y2, double r2) { double dx=x2-x1, dy=y2-y1; return dx*dx+dy*dy <= (r1+r2)*(r1+r2); }
bool Raylib_checkCollisionCircleRec(double cx, double cy, double r, double rx, double ry, double rw, double rh) { double nx=cx<rx?rx:(cx>rx+rw?rx+rw:cx), ny=cy<ry?ry:(cy>ry+rh?ry+rh:cy), dx=cx-nx, dy=cy-ny; return dx*dx+dy*dy <= r*r; }
bool Raylib_checkCollisionPointRec(double px, double py, double rx, double ry, double rw, double rh) { return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh; }
bool Raylib_checkCollisionPointCircle(double px, double py, double cx, double cy, double r) { double dx=px-cx, dy=py-cy; return dx*dx+dy*dy <= r*r; }
void Raylib_playSound(double f, double d, const char* w, double v) { (void)f;(void)d;(void)w;(void)v; }

void ImGui_init(double w, double h, const char* t) { g_wasi_rl_w = w; g_wasi_rl_h = h; printf("[ImGui] init(%d, %d, \"%s\")\n", (int)w, (int)h, t ? t : ""); }
void ImGui_newFrame(void) {}
bool ImGui_begin(const char* t, double x, double y, double w, double h) { (void)t;(void)x;(void)y;(void)w;(void)h; return true; }
void ImGui_end(void) {}
void ImGui_render(void) {}
void ImGui_runLoop(void* cb) { if (cb) invoke_closure_vec(cb, 0, NULL); }
void ImGui_setTheme(const char* n) { (void)n; }
char* ImGui_getTheme(void) { return tl_strdup_scoped("indigo"); }
bool ImGui_wantCaptureMouse(void) { return false; }
bool ImGui_wantCaptureKeyboard(void) { return false; }
bool ImGui_isItemHovered(void) { return false; }
void ImGui_sameLine(double s) { (void)s; }
void ImGui_spacing(double h) { (void)h; }
void ImGui_indent(double a) { (void)a; }
void ImGui_unindent(double a) { (void)a; }
void ImGui_columns(double c) { (void)c; }
void ImGui_nextColumn(void) {}
void ImGui_separator(void) {}
void ImGui_text(const char* t) { (void)t; }
void ImGui_textColored(const char* t, const char* c) { (void)t;(void)c; }
void ImGui_textDisabled(const char* t) { (void)t; }
void ImGui_textWrapped(const char* t) { (void)t; }
void ImGui_bulletText(const char* t) { (void)t; }
void ImGui_labelText(const char* l, const char* v) { (void)l;(void)v; }
void ImGui_progressBar(double f, const char* o) { (void)f;(void)o; }
bool ImGui_button(const char* l) { (void)l; return false; }
bool ImGui_smallButton(const char* l) { (void)l; return false; }
bool ImGui_coloredButton(const char* l, const char* c) { (void)l;(void)c; return false; }
bool ImGui_checkbox(const char* l, bool c) { (void)l; return c; }
bool ImGui_radioButton(const char* l, bool a) { (void)l;(void)a; return false; }
double ImGui_sliderFloat(const char* l, double v, double mn, double mx) { (void)l;(void)mn;(void)mx; return v; }
double ImGui_sliderInt(const char* l, double v, double mn, double mx) { (void)l;(void)mn;(void)mx; return v; }
double ImGui_dragFloat(const char* l, double v, double sp, double mn, double mx) { (void)l;(void)sp;(void)mn;(void)mx; return v; }
char* ImGui_inputText(const char* l, const char* t) { (void)l; return tl_strdup_scoped(t ? t : ""); }
double ImGui_combo(const char* l, double idx, void* it) { (void)l;(void)it; return idx; }
char* ImGui_colorEdit(const char* l, const char* c) { (void)l; return tl_strdup_scoped(c ? c : "#6366f1"); }
bool ImGui_collapsingHeader(const char* l, bool d) { (void)l; return d; }
double ImGui_tabBar(const char* id, void* tabs, double idx) { (void)id;(void)tabs; return idx; }
void ImGui_plotLines(const char* l, void* v, double mn, double mx, double h) { (void)l;(void)v;(void)mn;(void)mx;(void)h; }
void ImGui_plotHistogram(const char* l, void* v, double mn, double mx, double h) { (void)l;(void)v;(void)mn;(void)mx;(void)h; }

#endif /* !defined(__wasi__) */
