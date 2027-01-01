/* ============================================================================
 * TypeLang Freestanding WebAssembly Runtime (wasm32-unknown-unknown)
 * Zero libc / zero WASI dependencies — intended to be linked with:
 *   clang --target=wasm32-unknown-unknown -O2 -ffreestanding -nostdlib \
 *     -Wl,--no-entry -Wl,--export-all -Wl,--allow-undefined \
 *     program.ll runtime/tl_wasm_freestanding.c -o program.wasm
 *
 * Host imports (module "env") supplied by the companion .mjs loader:
 *   _tl_host_print_str(const char* s, int32_t len)
 *   _tl_host_println_str(const char* s, int32_t len)
 *   _tl_host_print_num(double n)
 *   _tl_host_println_num(double n)
 *   _tl_host_print_bool(int32_t b)
 *   _tl_host_println_bool(int32_t b)
 *   _tl_host_eprintln(const char* s, int32_t len)
 *   _tl_host_read_line_len(void) -> int32_t
 *   _tl_host_read_all_len(void) -> int32_t
 *   _tl_host_stdin_copy(char* dst, int32_t cap) -> int32_t
 *   _tl_host_panic(const char* s, int32_t len, int32_t code)
 *   _tl_host_exit(int32_t code)
 *   _tl_host_time_now(void) -> double
 *   _tl_host_random(void) -> double
 *   _tl_host_arg_count(void) -> int32_t
 *   _tl_host_arg_len(int32_t idx) -> int32_t
 *   _tl_host_arg_copy(int32_t idx, char* dst, int32_t cap) -> int32_t
 *   _tl_host_fs_read_len(const char* path, int32_t path_len) -> int32_t
 *   _tl_host_fs_read_copy(const char* path, int32_t path_len, char* dst, int32_t cap) -> int32_t
 *   _tl_host_fs_write(const char* path, int32_t path_len, const char* content, int32_t content_len)
 * ============================================================================ */

#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if defined(__wasm32__)
#define TL_IMPORT(name) __attribute__((import_module("env"), import_name(name)))
#define TL_EXPORT(name) __attribute__((export_name(name)))
extern unsigned char __heap_base;
#else
#define TL_IMPORT(name)
#define TL_EXPORT(name)
static unsigned char tl_fallback_heap[1024 * 1024];
#define __heap_base tl_fallback_heap[0]
#endif

/* Host imports */
TL_IMPORT("_tl_host_print_str") extern void _tl_host_print_str(const char* s, int32_t len);
TL_IMPORT("_tl_host_println_str") extern void _tl_host_println_str(const char* s, int32_t len);
TL_IMPORT("_tl_host_print_num") extern void _tl_host_print_num(double n);
TL_IMPORT("_tl_host_println_num") extern void _tl_host_println_num(double n);
TL_IMPORT("_tl_host_print_bool") extern void _tl_host_print_bool(int32_t b);
TL_IMPORT("_tl_host_println_bool") extern void _tl_host_println_bool(int32_t b);
TL_IMPORT("_tl_host_eprintln") extern void _tl_host_eprintln(const char* s, int32_t len);
TL_IMPORT("_tl_host_read_line_len") extern int32_t _tl_host_read_line_len(void);
TL_IMPORT("_tl_host_read_all_len") extern int32_t _tl_host_read_all_len(void);
TL_IMPORT("_tl_host_stdin_copy") extern int32_t _tl_host_stdin_copy(char* dst, int32_t cap);
TL_IMPORT("_tl_host_panic") extern void _tl_host_panic(const char* s, int32_t len, int32_t code);
TL_IMPORT("_tl_host_exit") extern void _tl_host_exit(int32_t code);
TL_IMPORT("_tl_host_time_now") extern double _tl_host_time_now(void);
TL_IMPORT("_tl_host_random") extern double _tl_host_random(void);
TL_IMPORT("_tl_host_arg_count") extern int32_t _tl_host_arg_count(void);
TL_IMPORT("_tl_host_arg_len") extern int32_t _tl_host_arg_len(int32_t idx);
TL_IMPORT("_tl_host_arg_copy") extern int32_t _tl_host_arg_copy(int32_t idx, char* dst, int32_t cap);
TL_IMPORT("_tl_host_fs_read_len") extern int32_t _tl_host_fs_read_len(const char* path, int32_t path_len);
TL_IMPORT("_tl_host_fs_read_copy") extern int32_t _tl_host_fs_read_copy(const char* path, int32_t path_len, char* dst, int32_t cap);
TL_IMPORT("_tl_host_fs_write") extern void _tl_host_fs_write(const char* path, int32_t path_len, const char* content, int32_t content_len);
TL_IMPORT("_tl_host_sleep") extern void _tl_host_sleep(double ms);
TL_IMPORT("_tl_host_net_connect") extern int32_t _tl_host_net_connect(const char* host, int32_t host_len, int32_t port);
TL_IMPORT("_tl_host_net_listen") extern int32_t _tl_host_net_listen(int32_t port);
TL_IMPORT("_tl_host_net_accept") extern int32_t _tl_host_net_accept(int32_t server);
TL_IMPORT("_tl_host_net_send") extern int32_t _tl_host_net_send(int32_t sock, const char* data, int32_t len);
TL_IMPORT("_tl_host_net_recv_len") extern int32_t _tl_host_net_recv_len(int32_t sock, int32_t max_bytes);
TL_IMPORT("_tl_host_net_recv_all_len") extern int32_t _tl_host_net_recv_all_len(int32_t sock, int32_t max_bytes);
TL_IMPORT("_tl_host_net_copy") extern int32_t _tl_host_net_copy(char* dst, int32_t cap);
TL_IMPORT("_tl_host_net_close") extern void _tl_host_net_close(int32_t sock);
TL_IMPORT("_tl_host_net_local_port") extern int32_t _tl_host_net_local_port(int32_t sock);
TL_IMPORT("_tl_host_net_set_timeout") extern int32_t _tl_host_net_set_timeout(int32_t sock, int32_t ms);
TL_IMPORT("_tl_host_net_resolve_len") extern int32_t _tl_host_net_resolve_len(const char* host, int32_t host_len);
TL_IMPORT("_tl_host_net_last_error_len") extern int32_t _tl_host_net_last_error_len(void);
TL_IMPORT("_tl_host_http_request_json") extern int32_t _tl_host_http_request_json(const char* method, int32_t mlen, const char* url, int32_t ulen, const char* headers_json, int32_t hlen, const char* body, int32_t blen);
TL_IMPORT("_tl_host_http_read_request_json") extern int32_t _tl_host_http_read_request_json(int32_t sock);
TL_IMPORT("_tl_host_http_write_response") extern int32_t _tl_host_http_write_response(int32_t sock, int32_t status, const char* body, int32_t blen, const char* ct, int32_t ctlen);
TL_IMPORT("_tl_host_thread_cpu_count") extern int32_t _tl_host_thread_cpu_count(void);
TL_IMPORT("_tl_host_http_serve_register") extern int32_t _tl_host_http_serve_register(int32_t server_id, int32_t requested_port);
TL_IMPORT("_tl_host_http_serve_unregister") extern void _tl_host_http_serve_unregister(int32_t server_id);
TL_IMPORT("_tl_host_http_stage_response") extern void _tl_host_http_stage_response(int32_t status, const char* body, int32_t blen, const char* ct, int32_t ctlen);

#if defined(__wasm32__)
#if defined(__clang__)
#define TL_NO_BUILTIN __attribute__((no_builtin("memcpy", "memmove", "memset")))
#else
#define TL_NO_BUILTIN
#endif
/* Freestanding memory intrinsics emitted by LLVM/Clang at -O2 */
TL_EXPORT("memcpy") TL_NO_BUILTIN
void* memcpy(void* dst, const void* src, size_t n) {
  unsigned char* d = (unsigned char*)dst;
  const unsigned char* s = (const unsigned char*)src;
  for (size_t i = 0; i < n; i++) d[i] = s[i];
  return dst;
}

TL_EXPORT("memmove") TL_NO_BUILTIN
void* memmove(void* dst, const void* src, size_t n) {
  unsigned char* d = (unsigned char*)dst;
  const unsigned char* s = (const unsigned char*)src;
  if (d < s) {
    for (size_t i = 0; i < n; i++) d[i] = s[i];
  } else if (d > s) {
    for (size_t i = n; i > 0; i--) d[i - 1] = s[i - 1];
  }
  return dst;
}

TL_EXPORT("memset") TL_NO_BUILTIN
void* memset(void* dst, int c, size_t n) {
  unsigned char* d = (unsigned char*)dst;
  unsigned char v = (unsigned char)c;
  for (size_t i = 0; i < n; i++) d[i] = v;
  return dst;
}
#endif


/* ============================================================================
 * Linear-memory Bump Allocator & Frame Arena
 * ============================================================================ */

#define TL_MAX_FRAME_DEPTH 64
static uintptr_t g_heap_ptr = 0;
static uintptr_t g_frame_stack[TL_MAX_FRAME_DEPTH];
static int g_frame_depth = 0;
static uintptr_t g_table_keep_end = 0;

static void ensure_heap_init(void) {
  if (g_heap_ptr == 0) {
    uintptr_t base = (uintptr_t)&__heap_base;
    g_heap_ptr = (base + 15u) & ~(uintptr_t)15u;
  }
}

TL_EXPORT("malloc")
void* malloc(size_t size) {
  ensure_heap_init();
  size_t aligned = (size + 15u) & ~(size_t)15u;
  if (aligned == 0) aligned = 16u;
#if defined(__wasm32__)
  size_t cur_bytes = (size_t)__builtin_wasm_memory_size(0) * 65536u;
  if (g_heap_ptr + aligned > cur_bytes) {
    size_t need = (g_heap_ptr + aligned) - cur_bytes;
    size_t pages = (need + 65535u) / 65536u;
    if (__builtin_wasm_memory_grow(0, pages) == (size_t)-1) {
      _tl_host_panic("out of wasm linear memory", 25, 1);
      return NULL;
    }
  }
#endif
  void* ptr = (void*)g_heap_ptr;
  g_heap_ptr += aligned;
  uint64_t* p = (uint64_t*)ptr;
  size_t words = aligned >> 3;
  for (size_t i = 0; i < words; i++) p[i] = 0ULL;
  return ptr;
}

TL_EXPORT("free")
void free(void* ptr) {
  (void)ptr;
}

/* ============================================================================
 * Minimal String / Memory Utilities (zero libc)
 * ============================================================================ */

static void tl_memcpy(void* dst, const void* src, size_t n) {
  uint8_t* d = (uint8_t*)dst;
  const uint8_t* s = (const uint8_t*)src;
  for (size_t i = 0; i < n; i++) d[i] = s[i];
}

size_t strlen(const char* s) {
  if (!s) return 0;
  size_t n = 0;
  while (s[n] != '\0') n++;
  return n;
}

char* strcpy(char* dst, const char* src) {
  if (!dst) return dst;
  size_t i = 0;
  if (src) {
    while (src[i] != '\0') {
      dst[i] = src[i];
      i++;
    }
  }
  dst[i] = '\0';
  return dst;
}

char* strcat(char* dst, const char* src) {
  if (!dst || !src) return dst;
  size_t off = strlen(dst);
  size_t i = 0;
  while (src[i] != '\0') {
    dst[off + i] = src[i];
    i++;
  }
  dst[off + i] = '\0';
  return dst;
}

int32_t strcmp(const char* a, const char* b) {
  if (a == b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  while (*a && (*a == *b)) {
    a++;
    b++;
  }
  return (int32_t)((unsigned char)*a) - (int32_t)((unsigned char)*b);
}

static int32_t tl_strncmp(const char* a, const char* b, size_t n) {
  for (size_t i = 0; i < n; i++) {
    unsigned char ca = (unsigned char)a[i];
    unsigned char cb = (unsigned char)b[i];
    if (ca != cb) return (int32_t)ca - (int32_t)cb;
    if (ca == 0) return 0;
  }
  return 0;
}

static const char* tl_strstr(const char* hay, const char* needle) {
  if (!hay || !needle) return NULL;
  if (needle[0] == '\0') return hay;
  size_t nlen = strlen(needle);
  size_t hlen = strlen(hay);
  if (nlen > hlen) return NULL;
  for (size_t i = 0; i <= hlen - nlen; i++) {
    if (tl_strncmp(hay + i, needle, nlen) == 0) return hay + i;
  }
  return NULL;
}

static char* tl_strdup(const char* s) {
  size_t n = strlen(s);
  char* out = (char*)malloc(n + 1);
  strcpy(out, s ? s : "");
  return out;
}

/* ============================================================================
 * Pointer Object Registry (prevents OOB reads on short C string literals)
 * ============================================================================ */

typedef enum {
  TL_OBJ_NONE = 0,
  TL_OBJ_DOUBLE = 1,
  TL_OBJ_BOOL = 2,
  TL_OBJ_RECORD = 3,
  TL_OBJ_CLOSURE = 4,
  TL_OBJ_CELL = 5,
  TL_OBJ_ENV = 6,
  TL_OBJ_ARRAY = 7,
  TL_OBJ_NUM_ARRAY = 8,
  TL_OBJ_ADT = 9,
  TL_OBJ_MAP = 10,
  TL_OBJ_SET = 11,
  TL_OBJ_FUTURE = 12,
  TL_OBJ_THREAD = 13,
  TL_OBJ_CHANNEL = 14,
  TL_OBJ_MUTEX = 15,
  TL_OBJ_ATOMIC = 16
} TLObjKind;

typedef struct {
  const void* ptr;
  uint32_t kind;
  uint32_t cap;
} TLObjEntry;

#define TL_OBJ_TOMBSTONE ((const void*)(uintptr_t)1)
#define TL_INIT_OBJ_CAP 2048u
#define TL_INIT_FRAME_BOX_CAP 1024u

static TLObjEntry g_init_obj_table[TL_INIT_OBJ_CAP];
static TLObjEntry* g_obj_table = g_init_obj_table;
static size_t g_obj_cap = TL_INIT_OBJ_CAP;
static size_t g_obj_count = 0;
static size_t g_obj_used = 0;

static const void* g_init_frame_boxes[TL_INIT_FRAME_BOX_CAP];
static const void** g_frame_boxes = g_init_frame_boxes;
static size_t g_frame_boxes_cap = TL_INIT_FRAME_BOX_CAP;
static size_t g_frame_boxes_len = 0;
static size_t g_frame_box_marks[TL_MAX_FRAME_DEPTH];

static size_t ptr_hash32(const void* p) {
  uint64_t x = (uint64_t)(uintptr_t)p;
  x ^= x >> 33;
  x *= 0xff51afd7ed558ccdULL;
  x ^= x >> 33;
  x *= 0xc4ceb9fe1a85ec53ULL;
  x ^= x >> 33;
  return (size_t)x;
}

static void obj_table_rehash(size_t new_cap) {
  TLObjEntry* nt = (TLObjEntry*)malloc(new_cap * sizeof(TLObjEntry));
  uintptr_t nt_end = (uintptr_t)nt + new_cap * sizeof(TLObjEntry);
  if (nt_end > g_table_keep_end) g_table_keep_end = nt_end;
  size_t live = 0;
  for (size_t i = 0; i < g_obj_cap; i++) {
    const void* p = g_obj_table[i].ptr;
    if (p != NULL && p != TL_OBJ_TOMBSTONE) {
      size_t idx = ptr_hash32(p) & (new_cap - 1u);
      while (nt[idx].ptr != NULL) idx = (idx + 1u) & (new_cap - 1u);
      nt[idx] = g_obj_table[i];
      live++;
    }
  }
  g_obj_table = nt;
  g_obj_cap = new_cap;
  g_obj_count = live;
  g_obj_used = live;
}

static void obj_table_grow(void) {
  size_t new_cap = (g_obj_count * 10u < g_obj_cap * 4u) ? g_obj_cap : (g_obj_cap * 2u);
  obj_table_rehash(new_cap);
}

static TLObjEntry* obj_find_entry(const void* ptr) {
  if (!ptr || ptr == TL_OBJ_TOMBSTONE) return NULL;
  size_t idx = ptr_hash32(ptr) & (g_obj_cap - 1u);
  while (g_obj_table[idx].ptr != NULL) {
    if (g_obj_table[idx].ptr == ptr) return &g_obj_table[idx];
    idx = (idx + 1u) & (g_obj_cap - 1u);
  }
  return NULL;
}

static void obj_register(const void* ptr, TLObjKind kind) {
  if (!ptr || ptr == TL_OBJ_TOMBSTONE) return;
  if ((g_obj_used + 1u) * 10u >= g_obj_cap * 7u) {
    obj_table_grow();
  }
  size_t idx = ptr_hash32(ptr) & (g_obj_cap - 1u);
  size_t first_tomb = (size_t)-1;
  while (g_obj_table[idx].ptr != NULL) {
    if (g_obj_table[idx].ptr == ptr) {
      g_obj_table[idx].kind = (uint32_t)kind;
      return;
    }
    if (g_obj_table[idx].ptr == TL_OBJ_TOMBSTONE && first_tomb == (size_t)-1) {
      first_tomb = idx;
    }
    idx = (idx + 1u) & (g_obj_cap - 1u);
  }
  size_t target = (first_tomb != (size_t)-1) ? first_tomb : idx;
  if (first_tomb == (size_t)-1) g_obj_used++;
  g_obj_table[target].ptr = ptr;
  g_obj_table[target].kind = (uint32_t)kind;
  g_obj_table[target].cap = 0u;
  g_obj_count++;

  if (g_frame_depth > 0 && (uintptr_t)ptr >= g_frame_stack[0]) {
    if (g_frame_boxes_len == g_frame_boxes_cap) {
      size_t nc = g_frame_boxes_cap * 2u;
      const void** np = (const void**)malloc(nc * sizeof(const void*));
      uintptr_t np_end = (uintptr_t)np + nc * sizeof(const void*);
      if (np_end > g_table_keep_end) g_table_keep_end = np_end;
      for (size_t i = 0; i < g_frame_boxes_len; i++) np[i] = g_frame_boxes[i];
      g_frame_boxes = np;
      g_frame_boxes_cap = nc;
    }
    g_frame_boxes[g_frame_boxes_len++] = ptr;
  }
}

static TLObjKind obj_kind_of(const void* ptr) {
  TLObjEntry* e = obj_find_entry(ptr);
  return e ? (TLObjKind)e->kind : TL_OBJ_NONE;
}

void tl_frame_begin(void) {
  ensure_heap_init();
  if (g_frame_depth >= TL_MAX_FRAME_DEPTH) {
    _tl_host_panic("frame arena nesting exceeded", 28, 1);
    return;
  }
  g_frame_box_marks[g_frame_depth] = g_frame_boxes_len;
  g_frame_stack[g_frame_depth++] = g_heap_ptr;
}

void tl_frame_end(void) {
  if (g_frame_depth <= 0) return;
  int d = --g_frame_depth;
  uintptr_t mark = g_frame_stack[d];
  size_t box_mark = g_frame_box_marks[d];
  for (size_t i = box_mark; i < g_frame_boxes_len; i++) {
    TLObjEntry* e = obj_find_entry(g_frame_boxes[i]);
    if (e && (uintptr_t)e->ptr >= mark) {
      e->ptr = TL_OBJ_TOMBSTONE;
      e->kind = 0;
      e->cap = 0u;
      if (g_obj_count > 0) g_obj_count--;
    }
  }
  g_frame_boxes_len = box_mark;
  if (mark != 0) {
    g_heap_ptr = (g_table_keep_end > mark) ? g_table_keep_end : mark;
  }
}

/* ============================================================================
 * Tagged Object Layouts (%struct.Array = { i32, ptr })
 * ============================================================================ */

typedef struct {
  double value;
} TLBoxDouble;

typedef struct {
  int32_t value;
} TLBoxBool;

typedef struct {
  void* value;
} TLCell;

typedef struct {
  int32_t count;
  void** slots;
} TLEnv;

typedef struct {
  int32_t is_method;
  void* fn_ptr;
  void* env;
  int32_t is_fn_ref;
} TLClosure;

#define TL_RECORD_INLINE_CAP 4u

typedef struct {
  char* key;
  void* val;
} TLRecordEntry;

typedef struct {
  TLRecordEntry* entries;
  size_t len;
  size_t cap;
  TLRecordEntry inline_entries[TL_RECORD_INLINE_CAP];
} TLRecord;

typedef struct {
  int32_t len;
  void** data;
} TLArray;

typedef struct {
  int32_t len;
  double* data;
} TLNumArray;

void _tl_array_register(void* arr) {
  if (!arr) return;
  obj_register(arr, TL_OBJ_ARRAY);
  TLObjEntry* e = obj_find_entry(arr);
  if (e && e->cap == 0u) {
    TLArray* a = (TLArray*)arr;
    e->cap = a->len > 0 ? (uint32_t)a->len : 1u;
  }
}

static bool is_array_ptr(const void* ptr) {
  return obj_kind_of(ptr) == TL_OBJ_ARRAY;
}

static bool is_num_array_ptr(const void* ptr) {
  return obj_kind_of(ptr) == TL_OBJ_NUM_ARRAY;
}

static bool is_any_array_ptr(const void* ptr) {
  TLObjKind k = obj_kind_of(ptr);
  return k == TL_OBJ_ARRAY || k == TL_OBJ_NUM_ARRAY;
}

static TLArray* array_alloc(size_t n) {
  TLArray* a = (TLArray*)malloc(sizeof(TLArray));
  a->len = (int32_t)n;
  size_t cap = n > 0u ? n : 8u;
  a->data = (void**)malloc(cap * sizeof(void*));
  obj_register(a, TL_OBJ_ARRAY);
  TLObjEntry* e = obj_find_entry(a);
  if (e) e->cap = (uint32_t)cap;
  return a;
}

static void array_append_in_place(TLArray* a, void* val) {
  if (!a) return;
  int32_t n = a->len > 0 ? a->len : 0;
  TLObjEntry* e = obj_find_entry(a);
  uint32_t cap = e ? e->cap : 0u;
  if ((uint32_t)n >= cap || !a->data) {
    uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
    if (new_cap <= (uint32_t)n) new_cap = (uint32_t)n + 16u;
    void** nd = (void**)malloc((size_t)new_cap * sizeof(void*));
    if (a->data && n > 0) tl_memcpy(nd, a->data, (size_t)n * sizeof(void*));
    a->data = nd;
    if (e) e->cap = new_cap;
  }
  a->data[n] = val;
  a->len = n + 1;
}

static TLNumArray* num_array_alloc(size_t n) {
  TLNumArray* a = (TLNumArray*)malloc(sizeof(TLNumArray));
  a->len = (int32_t)n;
  size_t cap = n > 0u ? n : 16u;
  a->data = (double*)malloc(cap * sizeof(double));
  obj_register(a, TL_OBJ_NUM_ARRAY);
  TLObjEntry* e = obj_find_entry(a);
  if (e) e->cap = (uint32_t)cap;
  return a;
}

static void num_array_append_in_place(TLNumArray* a, double val) {
  if (!a) return;
  int32_t n = a->len > 0 ? a->len : 0;
  TLObjEntry* e = obj_find_entry(a);
  uint32_t cap = e ? e->cap : 0u;
  if ((uint32_t)n >= cap || !a->data) {
    uint32_t new_cap = cap < 16u ? 16u : cap * 2u;
    if (new_cap <= (uint32_t)n) new_cap = (uint32_t)n + 16u;
    double* nd = (double*)malloc((size_t)new_cap * sizeof(double));
    if (a->data && n > 0) tl_memcpy(nd, a->data, (size_t)n * sizeof(double));
    a->data = nd;
    if (e) e->cap = new_cap;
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

void _tl_num_array_register(void* arr) {
  if (!arr) return;
  obj_register(arr, TL_OBJ_NUM_ARRAY);
  TLObjEntry* e = obj_find_entry(arr);
  if (e && e->cap == 0u) {
    TLNumArray* a = (TLNumArray*)arr;
    e->cap = a->len > 0 ? (uint32_t)a->len : 1u;
  }
}

void* _tl_box_double(double v);
double _tl_unbox_double(void* p);
void* _tl_call_member_argv(void* obj, const char* name, int32_t argc, void** argv);
void* _tl_index_get(void* target, void* idx);
void _tl_index_set(void* target, void* idx, void* val);

TL_EXPORT("_tl_num_array_from")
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

TL_EXPORT("_tl_num_array_push")
void* _tl_num_array_push(void* arr, double val) {
  if (!arr) return NULL;
  TLObjEntry* e = obj_find_entry(arr);
  if (e && (TLObjKind)e->kind == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)arr;
    int32_t n = a->len > 0 ? a->len : 0;
    if ((uint32_t)n >= e->cap || !a->data) {
      uint32_t new_cap = e->cap < 16u ? 16u : e->cap * 2u;
      if (new_cap <= (uint32_t)n) new_cap = (uint32_t)n + 16u;
      double* nd = (double*)malloc((size_t)new_cap * sizeof(double));
      if (a->data && n > 0) tl_memcpy(nd, a->data, (size_t)n * sizeof(double));
      a->data = nd;
      e->cap = new_cap;
    }
    a->data[n] = val;
    a->len = n + 1;
    return arr;
  }
  void* boxed = _tl_box_double(val);
  void* argv[1] = { boxed };
  return _tl_call_member_argv(arr, "push", 1, argv);
}

double _tl_num_array_get(void* arr, double idx) {
  if (!arr) return 0.0;
  if (is_num_array_ptr(arr)) {
    TLNumArray* a = (TLNumArray*)arr;
    int64_t i = (int64_t)idx;
    if (i < 0 || a->len <= 0 || (size_t)i >= (size_t)a->len || !a->data) return 0.0;
    return a->data[i];
  }
  return _tl_unbox_double(_tl_index_get(arr, _tl_box_double(idx)));
}

void _tl_num_array_set(void* arr, double idx, double val) {
  if (!arr) return;
  if (is_num_array_ptr(arr)) {
    TLNumArray* a = (TLNumArray*)arr;
    int64_t i = (int64_t)idx;
    if (i < 0) return;
    if (a->len > 0 && (size_t)i < (size_t)a->len && a->data) {
      a->data[i] = val;
    } else if ((size_t)i == (size_t)(a->len > 0 ? a->len : 0)) {
      num_array_append_in_place(a, val);
    }
    return;
  }
  _tl_index_set(arr, _tl_box_double(idx), _tl_box_double(val));
}

TL_EXPORT("_tl_array_push")
void* _tl_array_push(void* arr, void* val) {
  if (!arr) return NULL;
  TLObjEntry* e = obj_find_entry(arr);
  if (e && (TLObjKind)e->kind == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)arr;
    int32_t n = a->len > 0 ? a->len : 0;
    if ((uint32_t)n >= e->cap || !a->data) {
      uint32_t new_cap = e->cap < 16u ? 16u : e->cap * 2u;
      if (new_cap <= (uint32_t)n) new_cap = (uint32_t)n + 16u;
      void** nd = (void**)malloc((size_t)new_cap * sizeof(void*));
      if (a->data && n > 0) tl_memcpy(nd, a->data, (size_t)n * sizeof(void*));
      a->data = nd;
      e->cap = new_cap;
    }
    a->data[n] = val;
    a->len = n + 1;
    return arr;
  }
  if (e && (TLObjKind)e->kind == TL_OBJ_NUM_ARRAY) {
    return _tl_num_array_push(arr, _tl_unbox_double(val));
  }
  void* argv[1] = { val };
  return _tl_call_member_argv(arr, "push", 1, argv);
}

/* Forward declarations */
double len(void* p);
char* concat(const char* a, const char* b);
char* String_slice(const char* s, double start, double end);
char* String_substring(const char* s, double start, double end);
void* String_split(const char* s, const char* delim);
char* String_trim(const char* s);
char* String_toUpperCase(const char* s);
char* String_toLowerCase(const char* s);
bool String_contains(const char* s, const char* needle);
bool String_startsWith(const char* s, const char* prefix);
bool String_endsWith(const char* s, const char* suffix);
double String_indexOf(const char* s, const char* needle);
char* String_replace(const char* s, const char* search, const char* replacement);
void* Array_push(void* arr, void* val);
void* Array_pop(void* arr);
void* Array_map(void* arr, void* fn);
void* Array_filter(void* arr, void* fn);
void* Array_reduce(void* arr, void* a1, void* a2);
void* Array_slice(void* arr, double start, double end);
void* Array_concat(void* a, void* b);
char* Array_join(void* arr, const char* delim);
void* Array_reverse(void* arr);
bool Array_includes(void* arr, void* val);
double Array_indexOf(void* arr, void* val);
void* Array_find(void* arr, void* pred);
bool Array_some(void* arr, void* pred);
bool Array_every(void* arr, void* pred);
void* Array_flatMap(void* arr, void* fn);
void* Array_sort(void* arr);
void* Array_range(double start, double end);
char* String_repeat(const char* s, double count);
char* String_padStart(const char* s, double target_len, const char* pad);
char* String_padEnd(const char* s, double target_len, const char* pad);
double String_lastIndexOf(const char* s, const char* needle);
char* String_replaceAll(const char* s, const char* search, const char* replacement);
bool String_isEmpty(const char* s);
double Map_size(void* map);
double Set_size(void* set);
void* flatMap(void* a0, void* a1);

/* ============================================================================
 * IEEE-754 Pure-C Helpers & Math (no libm)
 * ============================================================================ */

static uint64_t dbl_to_bits(double d) {
  union { double d; uint64_t u; } u;
  u.d = d;
  return u.u;
}

static double bits_to_dbl(uint64_t bits) {
  union { double d; uint64_t u; } u;
  u.u = bits;
  return u.d;
}

static bool tl_isnan(double x) { return x != x; }
static bool tl_isinf(double x) {
  uint64_t b = dbl_to_bits(x) & 0x7fffffffffffffffULL;
  return b == 0x7ff0000000000000ULL;
}
static double tl_nan(void) { return bits_to_dbl(0x7ff8000000000000ULL); }
static double tl_pos_inf(void) { return bits_to_dbl(0x7ff0000000000000ULL); }
static double tl_neg_inf(void) { return bits_to_dbl(0xfff0000000000000ULL); }

#define TL_PI 3.14159265358979323846264338327950288
#define TL_HALF_PI 1.57079632679489661923132169163975144
#define TL_LN2 0.69314718055994530941723212145817657
#define TL_LN2_HI 0.693147180369123816490
#define TL_LN2_LO 1.90821492927058770002e-10
#define TL_SQRT3 1.73205080756887729352744634150587237

double Math_min(double a, double b) {
  if (tl_isnan(a) || tl_isnan(b)) return tl_nan();
  return a < b ? a : b;
}
double Math_max(double a, double b) {
  if (tl_isnan(a) || tl_isnan(b)) return tl_nan();
  return a > b ? a : b;
}
double Math_abs(double a) { return bits_to_dbl(dbl_to_bits(a) & 0x7fffffffffffffffULL); }

double Math_floor(double a) {
  if (tl_isnan(a) || tl_isinf(a)) return a;
  if (a >= 4503599627370496.0 || a <= -4503599627370496.0) return a;
  int64_t i = (int64_t)a;
  return (a < (double)i) ? (double)(i - 1) : (double)i;
}

double Math_ceil(double a) {
  if (tl_isnan(a) || tl_isinf(a)) return a;
  if (a >= 4503599627370496.0 || a <= -4503599627370496.0) return a;
  int64_t i = (int64_t)a;
  return (a > (double)i) ? (double)(i + 1) : (double)i;
}

double Math_round(double a) {
  if (tl_isnan(a) || tl_isinf(a) || a == 0.0) return a;
  if (a >= 4503599627370496.0 || a <= -4503599627370496.0) return a;
  if (a > 0.0) {
    double f = Math_floor(a);
    return (a - f >= 0.5) ? f + 1.0 : f;
  }
  double c = Math_ceil(a);
  return (c - a >= 0.5) ? c - 1.0 : c;
}

double Math_sqrt(double a) {
  if (tl_isnan(a) || a < 0.0) return tl_nan();
  if (a == 0.0 || tl_isinf(a)) return a;
  uint64_t u = dbl_to_bits(a);
  uint64_t guess_bits = (u >> 1) + 0x1ff8000000000000ULL;
  double x = bits_to_dbl(guess_bits);
  for (int i = 0; i < 6; i++) {
    x = 0.5 * (x + a / x);
  }
  return x;
}

static double tl_exp(double x) {
  if (tl_isnan(x)) return tl_nan();
  if (x > 709.782712893384) return tl_pos_inf();
  if (x < -745.1332191019412) return 0.0;
  double kd = Math_round(x * (1.0 / TL_LN2));
  int64_t k = (int64_t)kd;
  double r = (x - kd * TL_LN2_HI) - kd * TL_LN2_LO;
  double term = 1.0;
  double sum = 1.0;
  for (int i = 1; i <= 14; i++) {
    term *= r / (double)i;
    sum += term;
  }
  if (k <= -1022) {
    /* subnormal scale */
    sum *= bits_to_dbl((uint64_t)(k + 1022 + 1023) << 52);
    k = -1022;
  }
  if (k >= 1024) return tl_pos_inf();
  uint64_t scale_bits = (uint64_t)(k + 1023) << 52;
  return sum * bits_to_dbl(scale_bits);
}

double Math_log(double x) {
  if (tl_isnan(x) || x < 0.0) return tl_nan();
  if (x == 0.0) return tl_neg_inf();
  if (tl_isinf(x)) return tl_pos_inf();

  uint64_t bits = dbl_to_bits(x);
  int64_t exp2 = (int64_t)((bits >> 52) & 0x7ffU) - 1023;
  uint64_t mant = bits & 0x000fffffffffffffULL;

  if (exp2 == -1023) {
    /* Normalize subnormal input */
    while ((mant & 0x0010000000000000ULL) == 0ULL) {
      mant <<= 1;
      exp2--;
    }
    exp2++;
    mant &= 0x000fffffffffffffULL;
  }

  double m = bits_to_dbl(mant | 0x3ff0000000000000ULL); /* in [1.0, 2.0) */
  if (m > 1.4142135623730950488) {
    m *= 0.5;
    exp2 += 1;
  }
  double u = (m - 1.0) / (m + 1.0);
  double u2 = u * u;
  double term = u;
  double series = u;
  for (int k = 3; k <= 17; k += 2) {
    term *= u2;
    series += term / (double)k;
  }
  double dk = (double)exp2;
  return 2.0 * series + dk * TL_LN2_HI + dk * TL_LN2_LO;
}

double Math_pow(double a, double b) {
  if (b == 0.0) return 1.0;
  if (tl_isnan(a) || tl_isnan(b)) return tl_nan();
  if (a == 1.0) return 1.0;

  if (b >= -2147483648.0 && b <= 2147483647.0 && (double)((int32_t)b) == b) {
    int32_t e = (int32_t)b;
    bool neg = e < 0;
    uint32_t ue = neg ? (uint32_t)(-e) : (uint32_t)e;
    double base = a;
    double res = 1.0;
    while (ue > 0u) {
      if (ue & 1u) res *= base;
      ue >>= 1u;
      if (ue > 0u) base *= base;
    }
    return neg ? (1.0 / res) : res;
  }

  if (a == 0.0) return b > 0.0 ? 0.0 : tl_pos_inf();
  if (a < 0.0) return tl_nan();
  return tl_exp(b * Math_log(a));
}

static void tl_trig_reduce(double x, int* out_quad, double* out_r) {
  double kd = Math_round(x * (2.0 / TL_PI));
  /* Split PI/2 into two double parts for high-precision subtraction */
  const double pio2_hi = 1.5707963267948966;
  const double pio2_lo = 6.123233995736766e-17;
  double r = (x - kd * pio2_hi) - kd * pio2_lo;
  int64_t ki = (int64_t)kd;
  int q = (int)(ki & 3);
  if (q < 0) q += 4;
  *out_quad = q;
  *out_r = r;
}

static double tl_sin_kernel(double r) {
  double r2 = r * r;
  return r * (1.0 - r2 * ((1.0 / 6.0) - r2 * ((1.0 / 120.0) - r2 * ((1.0 / 5040.0) - r2 * ((1.0 / 362880.0) - r2 * (1.0 / 39916800.0))))));
}

static double tl_cos_kernel(double r) {
  double r2 = r * r;
  return 1.0 - r2 * (0.5 - r2 * ((1.0 / 24.0) - r2 * ((1.0 / 720.0) - r2 * ((1.0 / 40320.0) - r2 * (1.0 / 3628800.0)))));
}

double Math_sin(double a) {
  if (tl_isnan(a) || tl_isinf(a)) return tl_nan();
  int q = 0;
  double r = 0.0;
  tl_trig_reduce(a, &q, &r);
  switch (q) {
    case 0: return tl_sin_kernel(r);
    case 1: return tl_cos_kernel(r);
    case 2: return -tl_sin_kernel(r);
    default: return -tl_cos_kernel(r);
  }
}

double Math_cos(double a) {
  if (tl_isnan(a) || tl_isinf(a)) return tl_nan();
  int q = 0;
  double r = 0.0;
  tl_trig_reduce(a, &q, &r);
  switch (q) {
    case 0: return tl_cos_kernel(r);
    case 1: return -tl_sin_kernel(r);
    case 2: return -tl_cos_kernel(r);
    default: return tl_sin_kernel(r);
  }
}

static double tl_atan_unit(double t) {
  bool high = false;
  if (t > 0.2679491924311227) { /* tan(pi/12) = 2 - sqrt(3) */
    t = (t * TL_SQRT3 - 1.0) / (t + TL_SQRT3);
    high = true;
  }
  double t2 = t * t;
  double term = t;
  double sum = t;
  for (int k = 3; k <= 15; k += 2) {
    term = -term * t2;
    sum += term / (double)k;
  }
  return high ? (TL_PI / 6.0 + sum) : sum;
}

double Math_atan2(double y, double x) {
  if (tl_isnan(y) || tl_isnan(x)) return tl_nan();
  if (x == 0.0) {
    if (y > 0.0) return TL_HALF_PI;
    if (y < 0.0) return -TL_HALF_PI;
    return 0.0;
  }
  if (y == 0.0) {
    return (x < 0.0) ? TL_PI : 0.0;
  }
  double ay = Math_abs(y);
  double ax = Math_abs(x);
  double ang;
  if (ay <= ax) {
    ang = tl_atan_unit(ay / ax);
  } else {
    ang = TL_HALF_PI - tl_atan_unit(ax / ay);
  }
  if (x < 0.0) ang = TL_PI - ang;
  return (y < 0.0) ? -ang : ang;
}

double Math_bitwise_and(double a, double b) { return (double)((int32_t)a & (int32_t)b); }
double Math_bitwise_or(double a, double b) { return (double)((int32_t)a | (int32_t)b); }
double Math_bitwise_xor(double a, double b) { return (double)((int32_t)a ^ (int32_t)b); }
double Math_bitwise_not(double a) { return (double)(~(int32_t)a); }
double Math_bitwise_shl(double a, double b) { return (double)((int32_t)a << ((int32_t)b & 31)); }
double Math_bitwise_shr(double a, double b) { return (double)((int32_t)a >> ((int32_t)b & 31)); }

/* Standard C libm entrypoints used by LLVM intrinsic/frem lowering on wasm32-unknown-unknown */
double floor(double x) { return Math_floor(x); }
double ceil(double x) { return Math_ceil(x); }
double round(double x) { return Math_round(x); }
double fabs(double x) { return Math_abs(x); }
double sqrt(double x) { return Math_sqrt(x); }
double exp(double x) { return tl_exp(x); }
double log(double x) { return Math_log(x); }
double pow(double a, double b) { return Math_pow(a, b); }
double sin(double x) { return Math_sin(x); }
double cos(double x) { return Math_cos(x); }
double atan2(double y, double x) { return Math_atan2(y, x); }
double trunc(double x) {
  if (tl_isnan(x) || tl_isinf(x)) return x;
  if (x >= 4503599627370496.0 || x <= -4503599627370496.0) return x;
  return (double)(int64_t)x;
}
double fmod(double x, double y) {
  if (tl_isnan(x) || tl_isnan(y) || tl_isinf(x) || y == 0.0) return tl_nan();
  if (tl_isinf(y)) return x;
  double ay = Math_abs(y);
  double ax = Math_abs(x);
  if (ax < ay) return x;
  double q = trunc(x / y);
  return x - q * y;
}

/* ============================================================================
 * Boxing / Unboxing / IEEE-754 to_string / Dynamic Indexing & Arithmetic
 * ============================================================================ */

void* _tl_box_double(double v) {
  TLBoxDouble* b = (TLBoxDouble*)malloc(sizeof(TLBoxDouble));
  b->value = v;
  obj_register(b, TL_OBJ_DOUBLE);
  return b;
}

void* _tl_box_bool(bool v) {
  TLBoxBool* b = (TLBoxBool*)malloc(sizeof(TLBoxBool));
  b->value = v ? 1 : 0;
  obj_register(b, TL_OBJ_BOOL);
  return b;
}

double parse_float(const char* s);

double _tl_unbox_double(void* p) {
  if (!p) return 0.0;
  TLObjKind k = obj_kind_of(p);
  if (k == TL_OBJ_DOUBLE) return ((TLBoxDouble*)p)->value;
  if (k == TL_OBJ_BOOL) return ((TLBoxBool*)p)->value ? 1.0 : 0.0;
  if (k == TL_OBJ_CELL) return _tl_unbox_double(((TLCell*)p)->value);
  if (k == TL_OBJ_NONE) return parse_float((const char*)p);
  return 0.0;
}

bool _tl_unbox_bool(void* p) {
  if (!p) return false;
  TLObjKind k = obj_kind_of(p);
  if (k == TL_OBJ_BOOL) return ((TLBoxBool*)p)->value != 0;
  if (k == TL_OBJ_DOUBLE) return ((TLBoxDouble*)p)->value != 0.0;
  if (k == TL_OBJ_CELL) return _tl_unbox_bool(((TLCell*)p)->value);
  if (k == TL_OBJ_NONE) return ((const char*)p)[0] != '\0';
  return true;
}

char* to_string(double v) {
  if (tl_isnan(v)) return tl_strdup("NaN");
  if (v > 1e308) return tl_strdup("Infinity");
  if (v < -1e308) return tl_strdup("-Infinity");
  if (v == 0.0) return tl_strdup("0");

  char buf[96];
  int pos = 0;
  if (v < 0.0) {
    buf[pos++] = '-';
    v = -v;
  }

  /* Scientific notation for very large or tiny non-zero values */
  if (v >= 1e15 || v < 1e-6) {
    int exp10 = 0;
    while (v >= 1e16) { v *= 1e-16; exp10 += 16; }
    while (v >= 10.0) { v *= 0.1; exp10 += 1; }
    while (v < 1e-15) { v *= 1e16; exp10 -= 16; }
    while (v < 1.0) { v *= 10.0; exp10 -= 1; }

    uint64_t scaled = (uint64_t)(v * 1e11 + 0.5);
    if (scaled >= 1000000000000ULL) {
      scaled /= 10ULL;
      exp10++;
    }
    uint64_t lead = scaled / 100000000000ULL;
    uint64_t rem = scaled % 100000000000ULL;
    buf[pos++] = (char)('0' + (int)lead);
    if (rem > 0ULL) {
      buf[pos++] = '.';
      char fbuf[16];
      for (int i = 10; i >= 0; i--) {
        fbuf[i] = (char)('0' + (int)(rem % 10ULL));
        rem /= 10ULL;
      }
      int end = 10;
      while (end > 0 && fbuf[end] == '0') end--;
      for (int i = 0; i <= end; i++) buf[pos++] = fbuf[i];
    }
    buf[pos++] = 'e';
    if (exp10 < 0) {
      buf[pos++] = '-';
      exp10 = -exp10;
    } else {
      buf[pos++] = '+';
    }
    char ebuf[12];
    int elen = 0;
    if (exp10 == 0) ebuf[elen++] = '0';
    while (exp10 > 0) {
      ebuf[elen++] = (char)('0' + (exp10 % 10));
      exp10 /= 10;
    }
    for (int i = elen - 1; i >= 0; i--) buf[pos++] = ebuf[i];
    buf[pos] = '\0';
    return tl_strdup(buf);
  }

  /* Fixed decimal formatting with 10-digit rounded fractional precision */
  uint64_t int_part = (uint64_t)v;
  double frac = v - (double)int_part;
  const uint64_t SCALE = 10000000000ULL; /* 10^10 */
  uint64_t frac_scaled = (uint64_t)(frac * (double)SCALE + 0.5);
  if (frac_scaled >= SCALE) {
    int_part += 1ULL;
    frac_scaled -= SCALE;
  }

  char digits[32];
  int dlen = 0;
  if (int_part == 0ULL) {
    digits[dlen++] = '0';
  } else {
    uint64_t tmp = int_part;
    while (tmp > 0ULL && dlen < 30) {
      digits[dlen++] = (char)('0' + (int)(tmp % 10ULL));
      tmp /= 10ULL;
    }
  }
  for (int i = dlen - 1; i >= 0; i--) buf[pos++] = digits[i];

  if (frac_scaled > 0ULL) {
    buf[pos++] = '.';
    char fbuf[12];
    uint64_t tmp = frac_scaled;
    for (int i = 9; i >= 0; i--) {
      fbuf[i] = (char)('0' + (int)(tmp % 10ULL));
      tmp /= 10ULL;
    }
    int end = 9;
    while (end > 0 && fbuf[end] == '0') end--;
    for (int i = 0; i <= end; i++) buf[pos++] = fbuf[i];
  }
  buf[pos] = '\0';
  return tl_strdup(buf);
}

char* _tl_bool_to_string(bool b) {
  return tl_strdup(b ? "true" : "false");
}

char* _tl_any_to_string(void* p) {
  if (!p) return tl_strdup("null");
  TLObjKind k = obj_kind_of(p);
  if (k == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)p;
    char* out = tl_strdup("[");
    for (int32_t i = 0; i < a->len; i++) {
      if (i > 0) out = concat(out, ", ");
      out = concat(out, _tl_any_to_string(a->data ? a->data[i] : NULL));
    }
    return concat(out, "]");
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)p;
    char* out = tl_strdup("[");
    for (int32_t i = 0; i < a->len; i++) {
      if (i > 0) out = concat(out, ", ");
      out = concat(out, to_string(a->data ? a->data[i] : 0.0));
    }
    return concat(out, "]");
  }
  if (k == TL_OBJ_DOUBLE) return to_string(((TLBoxDouble*)p)->value);
  if (k == TL_OBJ_BOOL) return _tl_bool_to_string(((TLBoxBool*)p)->value != 0);
  if (k == TL_OBJ_CELL) return _tl_any_to_string(((TLCell*)p)->value);
  if (k == TL_OBJ_RECORD) return tl_strdup("[Object]");
  if (k == TL_OBJ_MAP) return tl_strdup("<Map>");
  if (k == TL_OBJ_SET) return tl_strdup("<Set>");
  if (k == TL_OBJ_FUTURE) return tl_strdup("<Future>");
  if (k == TL_OBJ_THREAD) return tl_strdup("<ThreadHandle>");
  if (k == TL_OBJ_CHANNEL) return tl_strdup("<Channel>");
  if (k == TL_OBJ_MUTEX) return tl_strdup("<Mutex>");
  if (k == TL_OBJ_ATOMIC) return tl_strdup("<Atomic>");
  if (k == TL_OBJ_ADT) return tl_strdup("<ADT>");
  if (k == TL_OBJ_CLOSURE) return tl_strdup("<function>");
  return (char*)p;
}

bool _tl_eq_any(void* a, void* b) {
  if (a == b) return true;
  if (!a || !b) return false;
  TLObjKind ka = obj_kind_of(a);
  TLObjKind kb = obj_kind_of(b);
  if (ka == TL_OBJ_NUM_ARRAY && kb == TL_OBJ_NUM_ARRAY) {
    TLNumArray* aa = (TLNumArray*)a;
    TLNumArray* ab = (TLNumArray*)b;
    if (aa->len != ab->len) return false;
    for (int32_t i = 0; i < aa->len; i++) {
      if ((aa->data ? aa->data[i] : 0.0) != (ab->data ? ab->data[i] : 0.0)) return false;
    }
    return true;
  }
  if ((ka == TL_OBJ_ARRAY || ka == TL_OBJ_NUM_ARRAY) &&
      (kb == TL_OBJ_ARRAY || kb == TL_OBJ_NUM_ARRAY)) {
    int32_t la = (ka == TL_OBJ_NUM_ARRAY) ? ((TLNumArray*)a)->len : ((TLArray*)a)->len;
    int32_t lb = (kb == TL_OBJ_NUM_ARRAY) ? ((TLNumArray*)b)->len : ((TLArray*)b)->len;
    if (la != lb) return false;
    for (int32_t i = 0; i < la; i++) {
      void* va = (ka == TL_OBJ_NUM_ARRAY)
        ? _tl_box_double(((TLNumArray*)a)->data ? ((TLNumArray*)a)->data[i] : 0.0)
        : (((TLArray*)a)->data ? ((TLArray*)a)->data[i] : NULL);
      void* vb = (kb == TL_OBJ_NUM_ARRAY)
        ? _tl_box_double(((TLNumArray*)b)->data ? ((TLNumArray*)b)->data[i] : 0.0)
        : (((TLArray*)b)->data ? ((TLArray*)b)->data[i] : NULL);
      if (!_tl_eq_any(va, vb)) return false;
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
  if (ka == TL_OBJ_DOUBLE && kb == TL_OBJ_DOUBLE) {
    return ((TLBoxDouble*)a)->value == ((TLBoxDouble*)b)->value;
  }
  if (ka == TL_OBJ_BOOL && kb == TL_OBJ_BOOL) {
    return ((TLBoxBool*)a)->value == ((TLBoxBool*)b)->value;
  }
  if (ka == TL_OBJ_NONE && kb == TL_OBJ_NONE) {
    return strcmp((const char*)a, (const char*)b) == 0;
  }
  return false;
}

/* Host-bridged print & diagnostics */
void _tl_print_str(const char* s) {
  const char* str = s ? s : "";
  _tl_host_print_str(str, (int32_t)strlen(str));
}

void _tl_println_str(const char* s) {
  const char* str = s ? s : "";
  _tl_host_println_str(str, (int32_t)strlen(str));
}

void _tl_print_num(double n) { _tl_host_print_num(n); }
void _tl_println_num(double n) { _tl_host_println_num(n); }
void _tl_print_bool(bool b) { _tl_host_print_bool(b ? 1 : 0); }
void _tl_println_bool(bool b) { _tl_host_println_bool(b ? 1 : 0); }

void IO_eprintln(const char* msg) {
  const char* s = msg ? msg : "";
  _tl_host_eprintln(s, (int32_t)strlen(s));
}

char* IO_readLine(void) {
  int32_t n = _tl_host_read_line_len();
  if (n <= 0) return tl_strdup("");
  char* buf = (char*)malloc((size_t)n + 1u);
  int32_t rd = _tl_host_stdin_copy(buf, n);
  if (rd < 0) rd = 0;
  if (rd > n) rd = n;
  buf[rd] = '\0';
  return buf;
}

char* IO_prompt(const char* msg) {
  if (msg && msg[0] != '\0') {
    _tl_host_print_str(msg, (int32_t)strlen(msg));
  }
  return IO_readLine();
}

char* IO_readAll(void) {
  int32_t n = _tl_host_read_all_len();
  if (n <= 0) return tl_strdup("");
  char* buf = (char*)malloc((size_t)n + 1u);
  int32_t rd = _tl_host_stdin_copy(buf, n);
  if (rd < 0) rd = 0;
  if (rd > n) rd = n;
  buf[rd] = '\0';
  return buf;
}

void _tl_panic(const char* msg, int32_t code) {
  const char* s = msg ? msg : "runtime error";
  _tl_host_panic(s, (int32_t)strlen(s), code != 0 ? code : 1);
}

void OS_exit(double code) { _tl_host_exit((int32_t)code); }
double time_now(void) { return _tl_host_time_now(); }
double Math_random(void) { return _tl_host_random(); }

/* Records (flat inline-4 + dynamic overflow with pointer-identity fast path) */
static void rec_reserve(TLRecord* r, size_t needed) {
  if (needed <= r->cap) return;
  size_t new_cap = r->cap == 0 ? TL_RECORD_INLINE_CAP : r->cap * 2u;
  if (new_cap < needed) new_cap = needed;
  TLRecordEntry* ne = (TLRecordEntry*)malloc(new_cap * sizeof(TLRecordEntry));
  if (r->entries && r->len > 0) {
    tl_memcpy(ne, r->entries, r->len * sizeof(TLRecordEntry));
  }
  r->entries = ne;
  r->cap = new_cap;
}

void* _tl_record_new(void) {
  TLRecord* r = (TLRecord*)malloc(sizeof(TLRecord));
  r->entries = r->inline_entries;
  r->len = 0;
  r->cap = TL_RECORD_INLINE_CAP;
  obj_register(r, TL_OBJ_RECORD);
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
  if (obj_kind_of(rec) != TL_OBJ_RECORD) {
    r->entries = r->inline_entries;
    r->len = 0;
    r->cap = TL_RECORD_INLINE_CAP;
    obj_register(rec, TL_OBJ_RECORD);
  }
  for (size_t i = 0; i < r->len; i++) {
    if (r->entries[i].key == key || strcmp(r->entries[i].key, key) == 0) {
      r->entries[i].val = val;
      return;
    }
  }
  rec_reserve(r, r->len + 1u);
  r->entries[r->len].key = tl_strdup(key);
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
  if (!dst) return;
  TLRecord* d = (TLRecord*)dst;
  if (!d->entries || d->cap == 0) {
    d->entries = d->inline_entries;
    d->cap = TL_RECORD_INLINE_CAP;
  }
  d->len = 0;
  obj_register(d, TL_OBJ_RECORD);
  if (!src || obj_kind_of(src) != TL_OBJ_RECORD) return;
  TLRecord* s = (TLRecord*)src;
  rec_reserve(d, s->len);
  for (size_t i = 0; i < s->len; i++) {
    _tl_record_set(d, s->entries[i].key, s->entries[i].val);
  }
}

void* _tl_record_get(void* rec, const char* key) {
  if (!rec || !key) return NULL;
  TLObjKind k = obj_kind_of(rec);
  if (k == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)rec;
    if (strcmp(key, "length") == 0) {
      return _tl_box_double((double)(a->len > 0 ? a->len : 0));
    }
    if (key[0] >= '0' && key[0] <= '9') {
      size_t idx = 0;
      const char* p = key;
      while (*p >= '0' && *p <= '9') {
        idx = idx * 10u + (size_t)(*p - '0');
        p++;
      }
      if (*p == '\0' && a->len > 0 && idx < (size_t)a->len && a->data) {
        return a->data[idx];
      }
    }
    return NULL;
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)rec;
    if (strcmp(key, "length") == 0) {
      return _tl_box_double((double)(a->len > 0 ? a->len : 0));
    }
    if (key[0] >= '0' && key[0] <= '9') {
      size_t idx = 0;
      const char* p = key;
      while (*p >= '0' && *p <= '9') {
        idx = idx * 10u + (size_t)(*p - '0');
        p++;
      }
      if (*p == '\0' && a->len > 0 && idx < (size_t)a->len && a->data) {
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

/* Closure environments & mutable cells */
void* _tl_env_alloc(int32_t count) {
  TLEnv* env = (TLEnv*)malloc(sizeof(TLEnv));
  env->count = count;
  env->slots = count > 0 ? (void**)malloc((size_t)count * sizeof(void*)) : NULL;
  obj_register(env, TL_OBJ_ENV);
  return env;
}

void _tl_env_set(void* env_ptr, int32_t idx, void* val) {
  if (!env_ptr || idx < 0 || obj_kind_of(env_ptr) != TL_OBJ_ENV) return;
  TLEnv* env = (TLEnv*)env_ptr;
  if (idx < env->count && env->slots) env->slots[idx] = val;
}

void* _tl_env_get(void* env_ptr, int32_t idx) {
  if (!env_ptr || idx < 0 || obj_kind_of(env_ptr) != TL_OBJ_ENV) return NULL;
  TLEnv* env = (TLEnv*)env_ptr;
  if (idx < env->count && env->slots) return env->slots[idx];
  return NULL;
}

void* _tl_cell_new(void* val) {
  TLCell* c = (TLCell*)malloc(sizeof(TLCell));
  c->value = val;
  obj_register(c, TL_OBJ_CELL);
  return c;
}

void* _tl_cell_get(void* cell) {
  if (!cell || obj_kind_of(cell) != TL_OBJ_CELL) return NULL;
  return ((TLCell*)cell)->value;
}

void _tl_cell_set(void* cell, void* val) {
  if (!cell || obj_kind_of(cell) != TL_OBJ_CELL) return;
  ((TLCell*)cell)->value = val;
}

/* Closures & ABI-safe dispatch */
void* _tl_make_closure(void* fn_ptr, void* env) {
  TLClosure* c = (TLClosure*)malloc(sizeof(TLClosure));
  c->is_method = 0;
  c->fn_ptr = fn_ptr;
  c->env = env;
  c->is_fn_ref = 0;
  obj_register(c, TL_OBJ_CLOSURE);
  return c;
}

void* _tl_make_fn_ref(void* fn_ptr) {
  TLClosure* c = (TLClosure*)malloc(sizeof(TLClosure));
  c->is_method = 0;
  c->fn_ptr = fn_ptr;
  c->env = NULL;
  c->is_fn_ref = 1;
  obj_register(c, TL_OBJ_CLOSURE);
  return c;
}

void* _tl_mark_method(void* clos) {
  if (clos && obj_kind_of(clos) == TL_OBJ_CLOSURE) {
    ((TLClosure*)clos)->is_method = 1;
  }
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

void* _tl_call_closure_argv(void* clos_ptr, int32_t argc, void** argv) {
  if (!clos_ptr) return NULL;
  if (obj_kind_of(clos_ptr) != TL_OBJ_CLOSURE) {
    switch (argc) {
      case 0: return ((TLFn0)clos_ptr)();
      case 1: return ((TLFn1)clos_ptr)(argv[0]);
      case 2: return ((TLFn2)clos_ptr)(argv[0], argv[1]);
      case 3: return ((TLFn3)clos_ptr)(argv[0], argv[1], argv[2]);
      case 4: return ((TLFn4)clos_ptr)(argv[0], argv[1], argv[2], argv[3]);
      case 5: return ((TLFn5)clos_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4]);
      case 6: return ((TLFn6)clos_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5]);
      case 7: return ((TLFn7)clos_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6]);
      case 8: return ((TLFn8)clos_ptr)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], argv[7]);
      default: return NULL;
    }
  }
  TLClosure* c = (TLClosure*)clos_ptr;
  void* fn = c->fn_ptr;
  if (!fn) return NULL;
  if (!c->is_fn_ref) {
    switch (argc) {
      case 0: return ((TLFn1)fn)(c->env);
      case 1: return ((TLFn2)fn)(c->env, argv[0]);
      case 2: return ((TLFn3)fn)(c->env, argv[0], argv[1]);
      case 3: return ((TLFn4)fn)(c->env, argv[0], argv[1], argv[2]);
      case 4: return ((TLFn5)fn)(c->env, argv[0], argv[1], argv[2], argv[3]);
      case 5: return ((TLFn6)fn)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4]);
      case 6: return ((TLFn7)fn)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4], argv[5]);
      case 7: return ((TLFn8)fn)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6]);
      case 8: return ((TLFn9)fn)(c->env, argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], argv[7]);
      default: return NULL;
    }
  }
  switch (argc) {
    case 0: return ((TLFn0)fn)();
    case 1: return ((TLFn1)fn)(argv[0]);
    case 2: return ((TLFn2)fn)(argv[0], argv[1]);
    case 3: return ((TLFn3)fn)(argv[0], argv[1], argv[2]);
    case 4: return ((TLFn4)fn)(argv[0], argv[1], argv[2], argv[3]);
    case 5: return ((TLFn5)fn)(argv[0], argv[1], argv[2], argv[3], argv[4]);
    case 6: return ((TLFn6)fn)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5]);
    case 7: return ((TLFn7)fn)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6]);
    case 8: return ((TLFn8)fn)(argv[0], argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], argv[7]);
    default: return NULL;
  }
}

void* _tl_call_member_argv(void* obj, const char* name, int32_t argc, void** argv) {
  if (!obj || !name) return NULL;
  TLObjKind k = obj_kind_of(obj);
  if (k == TL_OBJ_ARRAY || k == TL_OBJ_NUM_ARRAY) {
    int32_t alen = (k == TL_OBJ_NUM_ARRAY) ? ((TLNumArray*)obj)->len : ((TLArray*)obj)->len;
    if (strcmp(name, "push") == 0) {
      if (k == TL_OBJ_NUM_ARRAY) {
        _tl_num_array_push(obj, argc > 0 ? _tl_unbox_double(argv[0]) : 0.0);
      } else {
        array_append_in_place((TLArray*)obj, argc > 0 ? argv[0] : NULL);
      }
      return obj;
    }
    if (strcmp(name, "pop") == 0) return Array_pop(obj);
    if (strcmp(name, "shift") == 0) {
      if (k == TL_OBJ_NUM_ARRAY) {
        TLNumArray* na = (TLNumArray*)obj;
        if (na->len <= 0 || !na->data) return _tl_box_double(0.0);
        double first = na->data[0];
        for (int32_t i = 1; i < na->len; i++) na->data[i - 1] = na->data[i];
        na->len--;
        return _tl_box_double(first);
      }
      TLArray* a = (TLArray*)obj;
      if (a->len <= 0 || !a->data) return NULL;
      void* first = a->data[0];
      for (int32_t i = 1; i < a->len; i++) a->data[i - 1] = a->data[i];
      a->len--;
      return first;
    }
    if (strcmp(name, "unshift") == 0) {
      void* val = argc > 0 ? argv[0] : NULL;
      if (k == TL_OBJ_NUM_ARRAY) {
        TLNumArray* na = (TLNumArray*)obj;
        double dv = _tl_unbox_double(val);
        num_array_append_in_place(na, 0.0);
        for (int32_t i = na->len - 1; i > 0; i--) na->data[i] = na->data[i - 1];
        na->data[0] = dv;
        return _tl_box_double((double)na->len);
      }
      TLArray* a = (TLArray*)obj;
      array_append_in_place(a, NULL);
      for (int32_t i = a->len - 1; i > 0; i--) a->data[i] = a->data[i - 1];
      a->data[0] = val;
      return _tl_box_double((double)a->len);
    }
    if (strcmp(name, "splice") == 0) {
      int32_t n = alen > 0 ? alen : 0;
      int32_t start = argc > 0 ? (int32_t)_tl_unbox_double(argv[0]) : 0;
      if (start < 0) start = n + start;
      if (start < 0) start = 0;
      if (start > n) start = n;
      int32_t del = argc > 1 ? (int32_t)_tl_unbox_double(argv[1]) : (n - start);
      if (del < 0) del = 0;
      if (start + del > n) del = n - start;
      int32_t ins = argc > 2 ? (argc - 2) : 0;
      if (k == TL_OBJ_NUM_ARRAY) {
        TLNumArray* na = (TLNumArray*)obj;
        TLNumArray* removed = num_array_alloc((size_t)del);
        for (int32_t i = 0; i < del; i++) {
          removed->data[i] = na->data ? na->data[start + i] : 0.0;
        }
        int32_t new_len = n - del + ins;
        if (new_len > n) {
          for (int32_t k_add = 0; k_add < new_len - n; k_add++) num_array_append_in_place(na, 0.0);
        }
        int32_t tail = n - (start + del);
        if (tail > 0) {
          if (ins > del) {
            for (int32_t i = tail - 1; i >= 0; i--) na->data[start + ins + i] = na->data[start + del + i];
          } else if (ins < del) {
            for (int32_t i = 0; i < tail; i++) na->data[start + ins + i] = na->data[start + del + i];
          }
        }
        for (int32_t i = 0; i < ins; i++) na->data[start + i] = _tl_unbox_double(argv[2 + i]);
        na->len = new_len;
        return removed;
      }
      TLArray* a = (TLArray*)obj;
      TLArray* removed = array_alloc((size_t)del);
      for (int32_t i = 0; i < del; i++) {
        removed->data[i] = a->data ? a->data[start + i] : NULL;
      }
      int32_t new_len = n - del + ins;
      if (new_len > n) {
        for (int32_t k_add = 0; k_add < new_len - n; k_add++) array_append_in_place(a, NULL);
      }
      int32_t tail = n - (start + del);
      if (tail > 0) {
        if (ins > del) {
          for (int32_t i = tail - 1; i >= 0; i--) a->data[start + ins + i] = a->data[start + del + i];
        } else if (ins < del) {
          for (int32_t i = 0; i < tail; i++) a->data[start + ins + i] = a->data[start + del + i];
        }
      }
      for (int32_t i = 0; i < ins; i++) a->data[start + i] = argv[2 + i];
      a->len = new_len;
      return removed;
    }
    if (strcmp(name, "map") == 0) return Array_map(obj, argc > 0 ? argv[0] : NULL);
    if (strcmp(name, "filter") == 0) return Array_filter(obj, argc > 0 ? argv[0] : NULL);
    if (strcmp(name, "flatMap") == 0) return flatMap(obj, argc > 0 ? argv[0] : NULL);
    if (strcmp(name, "reduce") == 0) return Array_reduce(obj, argc > 0 ? argv[0] : NULL, argc > 1 ? argv[1] : NULL);
    if (strcmp(name, "slice") == 0) {
      double s = argc > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double e = argc > 1 ? _tl_unbox_double(argv[1]) : len(obj);
      return Array_slice(obj, s, e);
    }
    if (strcmp(name, "concat") == 0) return Array_concat(obj, argc > 0 ? argv[0] : NULL);
    if (strcmp(name, "join") == 0) return Array_join(obj, argc > 0 ? _tl_any_to_string(argv[0]) : ",");
    if (strcmp(name, "forEach") == 0 && argc > 0 && argv[0]) {
      for (int32_t i = 0; i < alen; i++) {
        void* item = (k == TL_OBJ_NUM_ARRAY)
          ? _tl_box_double(((TLNumArray*)obj)->data ? ((TLNumArray*)obj)->data[i] : 0.0)
          : (((TLArray*)obj)->data ? ((TLArray*)obj)->data[i] : NULL);
        void* fargs[2] = { item, _tl_box_double((double)i) };
        _tl_call_closure_argv(argv[0], 1, fargs);
      }
      return NULL;
    }
    if (strcmp(name, "indexOf") == 0 && argc > 0) {
      if (k == TL_OBJ_NUM_ARRAY) {
        double target = _tl_unbox_double(argv[0]);
        TLNumArray* na = (TLNumArray*)obj;
        for (int32_t i = 0; i < na->len; i++) {
          if (na->data && na->data[i] == target) return _tl_box_double((double)i);
        }
        return _tl_box_double(-1.0);
      }
      TLArray* a = (TLArray*)obj;
      for (int32_t i = 0; i < a->len; i++) {
        void* item = a->data ? a->data[i] : NULL;
        if (_tl_eq_any(item, argv[0])) return _tl_box_double((double)i);
      }
      return _tl_box_double(-1.0);
    }
    if ((strcmp(name, "includes") == 0 || strcmp(name, "contains") == 0) && argc > 0) {
      if (k == TL_OBJ_NUM_ARRAY) {
        double target = _tl_unbox_double(argv[0]);
        TLNumArray* na = (TLNumArray*)obj;
        for (int32_t i = 0; i < na->len; i++) {
          if (na->data && na->data[i] == target) return _tl_box_bool(true);
        }
        return _tl_box_bool(false);
      }
      TLArray* a = (TLArray*)obj;
      for (int32_t i = 0; i < a->len; i++) {
        void* item = a->data ? a->data[i] : NULL;
        if (_tl_eq_any(item, argv[0])) return _tl_box_bool(true);
      }
      return _tl_box_bool(false);
    }
    return NULL;
  }
  if (k == TL_OBJ_RECORD) {
    void* member = _tl_record_get(obj, name);
    if (member && obj_kind_of(member) == TL_OBJ_CLOSURE) {
      TLClosure* c = (TLClosure*)member;
      if (c->is_method) {
        void* buf[8];
        buf[0] = obj;
        int32_t n = argc > 7 ? 7 : argc;
        for (int32_t i = 0; i < n; i++) buf[i + 1] = argv[i];
        return _tl_call_closure_argv(member, n + 1, buf);
      }
      return _tl_call_closure_argv(member, argc, argv);
    }
    return NULL;
  }
  if (k == TL_OBJ_NONE) {
    const char* s = (const char*)obj;
    if (strcmp(name, "trim") == 0) return String_trim(s);
    if (strcmp(name, "toUpperCase") == 0 || strcmp(name, "toUpper") == 0) return String_toUpperCase(s);
    if (strcmp(name, "toLowerCase") == 0 || strcmp(name, "toLower") == 0) return String_toLowerCase(s);
    if (strcmp(name, "split") == 0) return String_split(s, argc > 0 ? _tl_any_to_string(argv[0]) : "");
    if (strcmp(name, "slice") == 0) {
      double st = argc > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double en = argc > 1 ? _tl_unbox_double(argv[1]) : (double)strlen(s);
      return String_slice(s, st, en);
    }
    if (strcmp(name, "substring") == 0) {
      double st = argc > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      double en = argc > 1 ? _tl_unbox_double(argv[1]) : (double)strlen(s);
      return String_substring(s, st, en);
    }
    if (strcmp(name, "contains") == 0 || strcmp(name, "includes") == 0) {
      return _tl_box_bool(String_contains(s, argc > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "startsWith") == 0) {
      return _tl_box_bool(String_startsWith(s, argc > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "endsWith") == 0) {
      return _tl_box_bool(String_endsWith(s, argc > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "indexOf") == 0) {
      return _tl_box_double(String_indexOf(s, argc > 0 ? _tl_any_to_string(argv[0]) : ""));
    }
    if (strcmp(name, "replace") == 0) {
      return String_replace(
        s,
        argc > 0 ? _tl_any_to_string(argv[0]) : "",
        argc > 1 ? _tl_any_to_string(argv[1]) : ""
      );
    }
    if (strcmp(name, "charAt") == 0) {
      double idx = argc > 0 ? _tl_unbox_double(argv[0]) : 0.0;
      return String_slice(s, idx, idx + 1.0);
    }
    if (strcmp(name, "concat") == 0) {
      return concat(s, argc > 0 ? _tl_any_to_string(argv[0]) : "");
    }
    if (strcmp(name, "length") == 0 || strcmp(name, "len") == 0) {
      return _tl_box_double((double)strlen(s));
    }
  }
  return NULL;
}

/* Dynamic indexing and mixed '+' helper */
void* _tl_index_get(void* target, void* idx) {
  if (!target) return NULL;
  TLObjKind tk = obj_kind_of(target);
  if (tk == TL_OBJ_NONE) {
    const char* s = (const char*)target;
    int64_t i = (int64_t)_tl_unbox_double(idx);
    int64_t n = (int64_t)strlen(s);
    if (i < 0 || i >= n) return tl_strdup("");
    char* ch = (char*)malloc(2u);
    ch[0] = s[i];
    ch[1] = '\0';
    return ch;
  }
  if (tk == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)target;
    int64_t i = (int64_t)_tl_unbox_double(idx);
    if (i < 0 || a->len <= 0 || (size_t)i >= (size_t)a->len || !a->data) return NULL;
    return a->data[i];
  }
  if (tk == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)target;
    int64_t i = (int64_t)_tl_unbox_double(idx);
    if (i < 0 || a->len <= 0 || (size_t)i >= (size_t)a->len || !a->data) return NULL;
    return _tl_box_double(a->data[i]);
  }
  if (tk == TL_OBJ_RECORD) {
    TLObjKind ik = idx ? obj_kind_of(idx) : TL_OBJ_NONE;
    if (idx && ik == TL_OBJ_NONE) {
      return _tl_record_get(target, (const char*)idx);
    }
    char* kstr = to_string(_tl_unbox_double(idx));
    return _tl_record_get(target, kstr);
  }
  return NULL;
}

void _tl_index_set(void* target, void* idx, void* val) {
  if (!target) return;
  TLObjKind tk = obj_kind_of(target);
  if (tk == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)target;
    int64_t i = (int64_t)_tl_unbox_double(idx);
    if (i < 0) return;
    if (a->len > 0 && (size_t)i < (size_t)a->len && a->data) {
      a->data[i] = val;
    } else if ((size_t)i == (size_t)(a->len > 0 ? a->len : 0)) {
      array_append_in_place(a, val);
    }
    return;
  }
  if (tk == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)target;
    int64_t i = (int64_t)_tl_unbox_double(idx);
    double dv = _tl_unbox_double(val);
    if (i < 0) return;
    if (a->len > 0 && (size_t)i < (size_t)a->len && a->data) {
      a->data[i] = dv;
    } else if ((size_t)i == (size_t)(a->len > 0 ? a->len : 0)) {
      num_array_append_in_place(a, dv);
    }
    return;
  }
  if (tk == TL_OBJ_RECORD) {
    TLObjKind ik = idx ? obj_kind_of(idx) : TL_OBJ_NONE;
    if (idx && ik == TL_OBJ_NONE) {
      _tl_record_set(target, (const char*)idx, val);
      return;
    }
    char* kstr = to_string(_tl_unbox_double(idx));
    _tl_record_set(target, kstr, val);
  }
}

void* _tl_add_any(void* a, void* b) {
  TLObjKind ka = a ? obj_kind_of(a) : TL_OBJ_DOUBLE;
  TLObjKind kb = b ? obj_kind_of(b) : TL_OBJ_DOUBLE;
  if ((a && ka == TL_OBJ_NONE) || (b && kb == TL_OBJ_NONE)) {
    return concat(_tl_any_to_string(a), _tl_any_to_string(b));
  }
  return _tl_box_double(_tl_unbox_double(a) + _tl_unbox_double(b));
}

/* Arrays & Ranges */
static size_t array_len_u(void* arr) {
  if (!arr) return 0u;
  TLObjKind k = obj_kind_of(arr);
  if (k == TL_OBJ_ARRAY) {
    int32_t n = ((TLArray*)arr)->len;
    return n > 0 ? (size_t)n : 0u;
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    int32_t n = ((TLNumArray*)arr)->len;
    return n > 0 ? (size_t)n : 0u;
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
  bool is_num = is_num_array_ptr(collection);
  if ((is_num && !((TLNumArray*)collection)->data) || (!is_num && !((TLArray*)collection)->data)) {
    return array_alloc(0);
  }
  TLArray* out = array_alloc(n);
  for (size_t i = 0; i < n; i++) {
    void* item = is_num ? _tl_box_double(((TLNumArray*)collection)->data[i]) : ((TLArray*)collection)->data[i];
    void* args[1] = { item };
    out->data[i] = _tl_call_closure_argv(fn, 1, args);
  }
  return out;
}

void* filter(void* a0, void* a1) {
  bool first_is_fn = a0 && obj_kind_of(a0) == TL_OBJ_CLOSURE;
  void* fn = first_is_fn ? a0 : a1;
  void* collection = first_is_fn ? a1 : a0;
  size_t n = array_len_u(collection);
  if (!collection || !fn || n == 0u) return array_alloc(0);
  bool is_num = is_num_array_ptr(collection);
  if ((is_num && !((TLNumArray*)collection)->data) || (!is_num && !((TLArray*)collection)->data)) {
    return array_alloc(0);
  }
  if (is_num) {
    TLNumArray* out = num_array_alloc(0);
    for (size_t i = 0; i < n; i++) {
      double dv = ((TLNumArray*)collection)->data[i];
      void* item = _tl_box_double(dv);
      void* args[1] = { item };
      if (_tl_unbox_bool(_tl_call_closure_argv(fn, 1, args))) {
        num_array_append_in_place(out, dv);
      }
    }
    return out;
  }
  TLArray* out = array_alloc(0);
  TLArray* src = (TLArray*)collection;
  for (size_t i = 0; i < n; i++) {
    void* item = src->data[i];
    void* args[1] = { item };
    if (_tl_unbox_bool(_tl_call_closure_argv(fn, 1, args))) {
      array_append_in_place(out, item);
    }
  }
  return out;
}

void* flatMap(void* a0, void* a1) {
  bool first_is_fn = a0 && obj_kind_of(a0) == TL_OBJ_CLOSURE;
  void* fn = first_is_fn ? a0 : a1;
  void* collection = first_is_fn ? a1 : a0;
  size_t n = array_len_u(collection);
  if (!collection || !fn || n == 0u) return array_alloc(0);
  bool is_num = is_num_array_ptr(collection);
  if ((is_num && !((TLNumArray*)collection)->data) || (!is_num && !((TLArray*)collection)->data)) {
    return array_alloc(0);
  }
  TLArray* out = array_alloc(0);
  for (size_t i = 0; i < n; i++) {
    void* item = is_num ? _tl_box_double(((TLNumArray*)collection)->data[i]) : ((TLArray*)collection)->data[i];
    void* args[1] = { item };
    void* mapped = _tl_call_closure_argv(fn, 1, args);
    if (mapped && is_any_array_ptr(mapped)) {
      size_t mn = array_len_u(mapped);
      bool m_num = is_num_array_ptr(mapped);
      for (size_t j = 0; j < mn; j++) {
        void* mv = m_num
          ? _tl_box_double(((TLNumArray*)mapped)->data ? ((TLNumArray*)mapped)->data[j] : 0.0)
          : (((TLArray*)mapped)->data ? ((TLArray*)mapped)->data[j] : NULL);
        array_append_in_place(out, mv);
      }
    }
  }
  return out;
}

void* Array_map(void* arr, void* fn) { return map(arr, fn); }
void* Array_filter(void* arr, void* fn) { return filter(arr, fn); }

void* Array_reduce(void* arr, void* a1, void* a2) {
  bool first_is_fn = a1 && obj_kind_of(a1) == TL_OBJ_CLOSURE;
  void* fn = first_is_fn ? a1 : a2;
  void* acc = first_is_fn ? a2 : a1;
  size_t n = array_len_u(arr);
  if (!arr || !fn || n == 0u) return acc;
  bool is_num = is_num_array_ptr(arr);
  if ((is_num && !((TLNumArray*)arr)->data) || (!is_num && !((TLArray*)arr)->data)) return acc;
  for (size_t i = 0; i < n; i++) {
    void* item = is_num ? _tl_box_double(((TLNumArray*)arr)->data[i]) : ((TLArray*)arr)->data[i];
    void* args[2] = { acc, item };
    acc = _tl_call_closure_argv(fn, 2, args);
  }
  return acc;
}

void* Array_push(void* arr, void* val) {
  size_t n = array_len_u(arr);
  if (is_num_array_ptr(arr)) {
    TLNumArray* out = num_array_alloc(n + 1u);
    if (n > 0u && ((TLNumArray*)arr)->data) {
      tl_memcpy(out->data, ((TLNumArray*)arr)->data, n * sizeof(double));
    }
    out->data[n] = _tl_unbox_double(val);
    return out;
  }
  TLArray* out = array_alloc(n + 1u);
  if (n > 0u && ((TLArray*)arr)->data) {
    tl_memcpy(out->data, ((TLArray*)arr)->data, n * sizeof(void*));
  }
  out->data[n] = val;
  return out;
}

void* Array_pop(void* arr) {
  if (!arr) return NULL;
  if (is_num_array_ptr(arr)) {
    TLNumArray* a = (TLNumArray*)arr;
    if (a->len <= 0 || !a->data) return NULL;
    a->len--;
    return _tl_box_double(a->data[a->len]);
  }
  if (!is_array_ptr(arr)) return NULL;
  TLArray* a = (TLArray*)arr;
  if (a->len <= 0 || !a->data) return NULL;
  a->len--;
  return a->data[a->len];
}

void* Array_slice(void* arr, double start, double end) {
  if (!arr) return array_alloc(0);
  if (!is_any_array_ptr(arr)) return String_slice((const char*)arr, start, end);
  int64_t n = (int64_t)array_len_u(arr);
  bool is_num = is_num_array_ptr(arr);
  if (n == 0 || (is_num ? !((TLNumArray*)arr)->data : !((TLArray*)arr)->data)) {
    return is_num ? (void*)num_array_alloc(0) : (void*)array_alloc(0);
  }
  int64_t s = clamp_slice_index(start, n);
  int64_t e = clamp_slice_index(end, n);
  if (e <= s) return is_num ? (void*)num_array_alloc(0) : (void*)array_alloc(0);
  size_t cnt = (size_t)(e - s);
  if (is_num) {
    TLNumArray* a = (TLNumArray*)arr;
    TLNumArray* out = num_array_alloc(cnt);
    for (size_t i = 0; i < cnt; i++) out->data[i] = a->data[(size_t)s + i];
    return out;
  }
  TLArray* a = (TLArray*)arr;
  TLArray* out = array_alloc(cnt);
  for (size_t i = 0; i < cnt; i++) out->data[i] = a->data[(size_t)s + i];
  return out;
}

void* Array_concat(void* a, void* b) {
  size_t na = array_len_u(a);
  size_t nb = array_len_u(b);
  bool a_num = is_num_array_ptr(a);
  bool b_num = is_num_array_ptr(b);
  if (na > 0u && (a_num ? !((TLNumArray*)a)->data : !((TLArray*)a)->data)) na = 0u;
  if (nb > 0u && (b_num ? !((TLNumArray*)b)->data : !((TLArray*)b)->data)) nb = 0u;
  if (a_num && (b_num || nb == 0u)) {
    TLNumArray* out = num_array_alloc(na + nb);
    for (size_t i = 0; i < na; i++) out->data[i] = ((TLNumArray*)a)->data[i];
    for (size_t j = 0; j < nb; j++) out->data[na + j] = ((TLNumArray*)b)->data[j];
    return out;
  }
  TLArray* out = array_alloc(na + nb);
  for (size_t i = 0; i < na; i++) {
    out->data[i] = a_num ? _tl_box_double(((TLNumArray*)a)->data[i]) : ((TLArray*)a)->data[i];
  }
  for (size_t j = 0; j < nb; j++) {
    out->data[na + j] = b_num ? _tl_box_double(((TLNumArray*)b)->data[j]) : ((TLArray*)b)->data[j];
  }
  return out;
}

char* Array_join(void* arr, const char* delim) {
  if (!delim) delim = "";
  if (!arr || !is_any_array_ptr(arr)) return tl_strdup("");
  bool is_num = is_num_array_ptr(arr);
  size_t n = array_len_u(arr);
  if (n == 0u || (is_num ? !((TLNumArray*)arr)->data : !((TLArray*)arr)->data)) return tl_strdup("");
  size_t dlen = strlen(delim);
  size_t total = 0u;
  char** parts = (char**)malloc(n * sizeof(char*));
  size_t* lens = (size_t*)malloc(n * sizeof(size_t));
  for (size_t i = 0; i < n; i++) {
    parts[i] = is_num ? to_string(((TLNumArray*)arr)->data[i]) : _tl_any_to_string(((TLArray*)arr)->data[i]);
    lens[i] = strlen(parts[i]);
    total += lens[i] + (i > 0u ? dlen : 0u);
  }
  char* out = (char*)malloc(total + 1u);
  size_t pos = 0u;
  for (size_t i = 0; i < n; i++) {
    if (i > 0u && dlen > 0u) {
      tl_memcpy(out + pos, delim, dlen);
      pos += dlen;
    }
    if (lens[i] > 0u) {
      tl_memcpy(out + pos, parts[i], lens[i]);
      pos += lens[i];
    }
  }
  out[pos] = '\0';
  return out;
}

/* Strings & core stdlib */
char* concat(const char* a, const char* b) {
  const char* sa = a ? a : "";
  const char* sb = b ? b : "";
  size_t la = strlen(sa);
  size_t lb = strlen(sb);
  char* out = (char*)malloc(la + lb + 1);
  strcpy(out, sa);
  strcat(out, sb);
  return out;
}

char* String_concat(const char* a, const char* b) { return concat(a, b); }

static bool is_ascii_space(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v';
}

char* String_trim(const char* s) {
  if (!s) return tl_strdup("");
  const char* start = s;
  while (*start && is_ascii_space(*start)) start++;
  const char* end = start + strlen(start);
  while (end > start && is_ascii_space(end[-1])) end--;
  size_t n = (size_t)(end - start);
  char* out = (char*)malloc(n + 1u);
  if (n > 0u) tl_memcpy(out, start, n);
  out[n] = '\0';
  return out;
}

char* String_toUpperCase(const char* s) {
  if (!s) return tl_strdup("");
  size_t n = strlen(s);
  char* out = (char*)malloc(n + 1u);
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    out[i] = (c >= 'a' && c <= 'z') ? (char)(c - ('a' - 'A')) : c;
  }
  out[n] = '\0';
  return out;
}

char* String_toLowerCase(const char* s) {
  if (!s) return tl_strdup("");
  size_t n = strlen(s);
  char* out = (char*)malloc(n + 1u);
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    out[i] = (c >= 'A' && c <= 'Z') ? (char)(c + ('a' - 'A')) : c;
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
      char* ch = (char*)malloc(2u);
      ch[0] = s[i];
      ch[1] = '\0';
      array_append_in_place(out, ch);
    }
    return out;
  }
  const char* cur = s;
  for (;;) {
    const char* hit = tl_strstr(cur, delim);
    if (!hit) {
      array_append_in_place(out, tl_strdup(cur));
      break;
    }
    size_t part_len = (size_t)(hit - cur);
    char* part = (char*)malloc(part_len + 1u);
    if (part_len > 0u) tl_memcpy(part, cur, part_len);
    part[part_len] = '\0';
    array_append_in_place(out, part);
    cur = hit + d_len;
  }
  return out;
}

char* String_slice(const char* s, double start, double end) {
  if (!s) return tl_strdup("");
  int64_t n = (int64_t)strlen(s);
  int64_t st = clamp_slice_index(start, n);
  int64_t en = clamp_slice_index(end, n);
  if (en <= st) return tl_strdup("");
  size_t len_out = (size_t)(en - st);
  char* out = (char*)malloc(len_out + 1u);
  tl_memcpy(out, s + st, len_out);
  out[len_out] = '\0';
  return out;
}

char* String_substring(const char* s, double start, double end) {
  if (!s) return tl_strdup("");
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
  char* out = (char*)malloc(len_out + 1u);
  if (len_out > 0u) tl_memcpy(out, s + st, len_out);
  out[len_out] = '\0';
  return out;
}

bool String_contains(const char* s, const char* needle) {
  if (!s || !needle) return false;
  return tl_strstr(s, needle) != NULL;
}

bool String_startsWith(const char* s, const char* prefix) {
  if (!s || !prefix) return false;
  return tl_strncmp(s, prefix, strlen(prefix)) == 0;
}

bool String_endsWith(const char* s, const char* suffix) {
  if (!s || !suffix) return false;
  size_t slen = strlen(s);
  size_t xlen = strlen(suffix);
  if (xlen > slen) return false;
  return tl_strncmp(s + (slen - xlen), suffix, xlen) == 0;
}

double String_indexOf(const char* s, const char* needle) {
  if (!s || !needle) return -1.0;
  const char* hit = tl_strstr(s, needle);
  return hit ? (double)(hit - s) : -1.0;
}

char* String_replace(const char* s, const char* search, const char* replacement) {
  if (!s) return tl_strdup("");
  if (!search) search = "";
  if (!replacement) replacement = "";
  size_t slen = strlen(s);
  size_t qlen = strlen(search);
  size_t rlen = strlen(replacement);
  if (qlen == 0u) return concat(replacement, s);
  const char* hit = tl_strstr(s, search);
  if (!hit) return tl_strdup(s);
  size_t prefix_len = (size_t)(hit - s);
  size_t suffix_len = slen - prefix_len - qlen;
  char* out = (char*)malloc(prefix_len + rlen + suffix_len + 1u);
  if (prefix_len > 0u) tl_memcpy(out, s, prefix_len);
  if (rlen > 0u) tl_memcpy(out + prefix_len, replacement, rlen);
  if (suffix_len > 0u) tl_memcpy(out + prefix_len + rlen, hit + qlen, suffix_len);
  out[prefix_len + rlen + suffix_len] = '\0';
  return out;
}

double String_charCodeAt(const char* s, double idx) {
  if (!s) return -1.0;
  int32_t i = (int32_t)idx;
  size_t n = strlen(s);
  if (i < 0 || (size_t)i >= n) return -1.0;
  return (double)((unsigned char)s[i]);
}

char* String_fromCharCode(double code) {
  char* out = (char*)malloc(2);
  out[0] = (char)(((int32_t)code) & 0xff);
  out[1] = '\0';
  return out;
}

double len(void* p) {
  if (!p) return 0.0;
  TLObjKind k = obj_kind_of(p);
  if (k == TL_OBJ_ARRAY) {
    int32_t n = ((TLArray*)p)->len;
    return (double)(n > 0 ? n : 0);
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    int32_t n = ((TLNumArray*)p)->len;
    return (double)(n > 0 ? n : 0);
  }
  if (k == TL_OBJ_MAP) {
    return Map_size(p);
  }
  if (k == TL_OBJ_SET) {
    return Set_size(p);
  }
  if (k == TL_OBJ_RECORD) {
    void* lv = _tl_record_get(p, "length");
    return lv ? _tl_unbox_double(lv) : 0.0;
  }
  if (k == TL_OBJ_NONE) {
    return (double)strlen((const char*)p);
  }
  return 0.0;
}

double parse_int(const char* s) {
  if (!s) return 0.0;
  int sign = 1;
  size_t i = 0;
  while (is_ascii_space(s[i])) i++;
  if (s[i] == '-') { sign = -1; i++; }
  else if (s[i] == '+') i++;
  double val = 0.0;
  while (s[i] >= '0' && s[i] <= '9') {
    val = val * 10.0 + (double)(s[i] - '0');
    i++;
  }
  return val * (double)sign;
}

double parse_float(const char* s) {
  if (!s) return 0.0;
  int sign = 1;
  size_t i = 0;
  while (is_ascii_space(s[i])) i++;
  if (s[i] == '-') { sign = -1; i++; }
  else if (s[i] == '+') i++;
  double val = 0.0;
  while (s[i] >= '0' && s[i] <= '9') {
    val = val * 10.0 + (double)(s[i] - '0');
    i++;
  }
  if (s[i] == '.') {
    i++;
    double scale = 0.1;
    while (s[i] >= '0' && s[i] <= '9') {
      val += (double)(s[i] - '0') * scale;
      scale *= 0.1;
      i++;
    }
  }
  if (s[i] == 'e' || s[i] == 'E') {
    size_t saved = i;
    i++;
    int esign = 1;
    if (s[i] == '-') { esign = -1; i++; }
    else if (s[i] == '+') i++;
    if (s[i] >= '0' && s[i] <= '9') {
      int exp10 = 0;
      while (s[i] >= '0' && s[i] <= '9') {
        if (exp10 < 1000) exp10 = exp10 * 10 + (int)(s[i] - '0');
        i++;
      }
      val *= Math_pow(10.0, (double)(esign * exp10));
    } else {
      i = saved;
    }
  }
  return val * (double)sign;
}

void* OS_args(void) {
  int32_t count = _tl_host_arg_count();
  if (count < 0) count = 0;
  TLArray* arr = array_alloc((size_t)count);
  for (int32_t i = 0; i < count; i++) {
    int32_t n = _tl_host_arg_len(i);
    if (n < 0) n = 0;
    char* buf = (char*)malloc((size_t)n + 1u);
    int32_t copied = _tl_host_arg_copy(i, buf, n);
    if (copied < 0) copied = 0;
    if (copied > n) copied = n;
    buf[copied] = '\0';
    arr->data[i] = buf;
  }
  return arr;
}

double OS_argCount(void) {
  int32_t count = _tl_host_arg_count();
  return count > 0 ? (double)count : 0.0;
}

char* FS_readFile(const char* path) {
  if (!path) return tl_strdup("");
  int32_t plen = (int32_t)strlen(path);
  int32_t flen = _tl_host_fs_read_len(path, plen);
  if (flen < 0) return tl_strdup("");
  char* buf = (char*)malloc((size_t)flen + 1u);
  int32_t rd = _tl_host_fs_read_copy(path, plen, buf, flen);
  if (rd < 0) rd = 0;
  if (rd > flen) rd = flen;
  buf[rd] = '\0';
  return buf;
}

void FS_writeFile(const char* path, const char* content) {
  if (!path) return;
  const char* body = content ? content : "";
  _tl_host_fs_write(path, (int32_t)strlen(path), body, (int32_t)strlen(body));
}

bool FS_exists(const char* path) {
  if (!path || !path[0]) return false;
  return _tl_host_fs_read_len(path, (int32_t)strlen(path)) >= 0;
}

void* FS_readDir(const char* path) {
  (void)path;
  return array_alloc(0);
}

bool FS_mkdir(const char* path) {
  (void)path;
  return false;
}

bool FS_remove(const char* path) {
  (void)path;
  return false;
}

char* OS_env(const char* name) {
  (void)name;
  return tl_strdup("");
}

/* ============================================================================
 * Extended Stdlib (Freestanding WASM): ADT/Option/Result/Either, Array,
 * String, Map, Set, JSON
 * ============================================================================ */

typedef struct {
  int32_t tag;
  const char* ctor_name;
  int32_t arity;
  void** fields;
} TLAdt;

static void* wasm_adt_new(int32_t tag, const char* ctor_name, int32_t arity, void* a0) {
  TLAdt* adt = (TLAdt*)malloc(sizeof(TLAdt));
  adt->tag = tag;
  adt->ctor_name = ctor_name;
  adt->arity = arity;
  adt->fields = NULL;
  if (arity > 0) {
    adt->fields = (void**)malloc((size_t)arity * sizeof(void*));
    adt->fields[0] = a0;
  }
  obj_register(adt, TL_OBJ_ADT);
  return adt;
}

static bool wasm_adt_is(void* p, const char* ctor_name) {
  if (!p || obj_kind_of(p) != TL_OBJ_ADT) return false;
  TLAdt* adt = (TLAdt*)p;
  if (!adt->ctor_name || !ctor_name) return false;
  return strcmp(adt->ctor_name, ctor_name) == 0;
}

static void* wasm_adt_field0(void* p) {
  if (!p || obj_kind_of(p) != TL_OBJ_ADT) return NULL;
  TLAdt* adt = (TLAdt*)p;
  return (adt->arity > 0 && adt->fields) ? adt->fields[0] : NULL;
}

void* _tl_adt_field(void* p, int32_t idx) {
  if (!p || obj_kind_of(p) != TL_OBJ_ADT || idx < 0) return NULL;
  TLAdt* adt = (TLAdt*)p;
  return (idx < adt->arity && adt->fields) ? adt->fields[idx] : NULL;
}

/* --- Option / Result / Either --- */
void* Option_Some(void* val) { return wasm_adt_new(0, "Some", 1, val); }
void* Option_pure(void* val) { return Option_Some(val); }
void* Option_None(void) { return wasm_adt_new(1, "None", 0, NULL); }
void* Option_isSome(void* opt) { return _tl_box_bool(wasm_adt_is(opt, "Some")); }
void* Option_isNone(void* opt) { return _tl_box_bool(!opt || wasm_adt_is(opt, "None")); }
void* Option_getOrElse(void* opt, void* fallback) {
  return wasm_adt_is(opt, "Some") ? wasm_adt_field0(opt) : fallback;
}
void* Option_map(void* opt, void* fn) {
  if (wasm_adt_is(opt, "Some")) {
    void* a[1] = { wasm_adt_field0(opt) };
    return Option_Some(_tl_call_closure_argv(fn, 1, a));
  }
  return Option_None();
}
void* Option_flatMap(void* opt, void* fn) {
  if (wasm_adt_is(opt, "Some")) {
    void* a[1] = { wasm_adt_field0(opt) };
    return _tl_call_closure_argv(fn, 1, a);
  }
  return Option_None();
}
void* Option_filter(void* opt, void* pred) {
  if (wasm_adt_is(opt, "Some")) {
    void* a[1] = { wasm_adt_field0(opt) };
    if (_tl_unbox_bool(_tl_call_closure_argv(pred, 1, a))) return opt;
  }
  return Option_None();
}
void* Option_flatten(void* opt) {
  return wasm_adt_is(opt, "Some") ? wasm_adt_field0(opt) : Option_None();
}
void* Option_orElse(void* opt, void* fallback) {
  return wasm_adt_is(opt, "Some") ? opt : fallback;
}
void* Option_fromNullable(void* val) {
  return val ? Option_Some(val) : Option_None();
}
void* Result_Ok(void* val);
void* Result_Err(void* err);
void* Option_fold(void* opt, void* fallback, void* fn) {
  if (wasm_adt_is(opt, "Some")) {
    void* a[1] = { wasm_adt_field0(opt) };
    return _tl_call_closure_argv(fn, 1, a);
  }
  return fallback;
}
void* Option_toResult(void* opt, void* err) {
  return wasm_adt_is(opt, "Some") ? Result_Ok(wasm_adt_field0(opt)) : Result_Err(err);
}

void* Result_Ok(void* val) { return wasm_adt_new(0, "Ok", 1, val); }
void* Result_pure(void* val) { return Result_Ok(val); }
void* Result_Err(void* err) { return wasm_adt_new(1, "Err", 1, err); }
void* Result_isOk(void* res) { return _tl_box_bool(wasm_adt_is(res, "Ok")); }
void* Result_isErr(void* res) { return _tl_box_bool(!res || wasm_adt_is(res, "Err")); }
void* Result_getOrElse(void* res, void* fallback) {
  return wasm_adt_is(res, "Ok") ? wasm_adt_field0(res) : fallback;
}
void* Result_map(void* res, void* fn) {
  if (wasm_adt_is(res, "Ok")) {
    void* a[1] = { wasm_adt_field0(res) };
    return Result_Ok(_tl_call_closure_argv(fn, 1, a));
  }
  return res;
}
void* Result_mapError(void* res, void* fn) {
  if (wasm_adt_is(res, "Err")) {
    void* a[1] = { wasm_adt_field0(res) };
    return Result_Err(_tl_call_closure_argv(fn, 1, a));
  }
  return res;
}
void* Result_flatMap(void* res, void* fn) {
  if (wasm_adt_is(res, "Ok")) {
    void* a[1] = { wasm_adt_field0(res) };
    return _tl_call_closure_argv(fn, 1, a);
  }
  return res;
}
void* Result_orElse(void* res, void* fallback) {
  return wasm_adt_is(res, "Ok") ? res : fallback;
}
void* Result_fold(void* res, void* on_err, void* on_ok) {
  if (wasm_adt_is(res, "Ok")) {
    void* a[1] = { wasm_adt_field0(res) };
    return _tl_call_closure_argv(on_ok, 1, a);
  }
  if (wasm_adt_is(res, "Err")) {
    void* a[1] = { wasm_adt_field0(res) };
    return _tl_call_closure_argv(on_err, 1, a);
  }
  return NULL;
}
void* Result_toOption(void* res) {
  return wasm_adt_is(res, "Ok") ? Option_Some(wasm_adt_field0(res)) : Option_None();
}

void* Either_Left(void* val) { return wasm_adt_new(0, "Left", 1, val); }
void* Either_Right(void* val) { return wasm_adt_new(1, "Right", 1, val); }
void* Either_pure(void* val) { return Either_Right(val); }
void* Either_isLeft(void* e) { return _tl_box_bool(!e || wasm_adt_is(e, "Left")); }
void* Either_isRight(void* e) { return _tl_box_bool(wasm_adt_is(e, "Right")); }
void* Either_getOrElse(void* e, void* fallback) {
  return wasm_adt_is(e, "Right") ? wasm_adt_field0(e) : fallback;
}
void* Either_map(void* e, void* fn) {
  if (wasm_adt_is(e, "Right")) {
    void* a[1] = { wasm_adt_field0(e) };
    return Either_Right(_tl_call_closure_argv(fn, 1, a));
  }
  return e;
}
void* Either_mapLeft(void* e, void* fn) {
  if (wasm_adt_is(e, "Left")) {
    void* a[1] = { wasm_adt_field0(e) };
    return Either_Left(_tl_call_closure_argv(fn, 1, a));
  }
  return e;
}
void* Either_flatMap(void* e, void* fn) {
  if (wasm_adt_is(e, "Right")) {
    void* a[1] = { wasm_adt_field0(e) };
    return _tl_call_closure_argv(fn, 1, a);
  }
  return e;
}
void* Either_swap(void* e) {
  if (wasm_adt_is(e, "Right")) return Either_Left(wasm_adt_field0(e));
  if (wasm_adt_is(e, "Left")) return Either_Right(wasm_adt_field0(e));
  return e;
}
void* Either_fold(void* e, void* on_left, void* on_right) {
  if (wasm_adt_is(e, "Right")) {
    void* a[1] = { wasm_adt_field0(e) };
    return _tl_call_closure_argv(on_right, 1, a);
  }
  if (wasm_adt_is(e, "Left")) {
    void* a[1] = { wasm_adt_field0(e) };
    return _tl_call_closure_argv(on_left, 1, a);
  }
  return NULL;
}

/* --- Extended Array --- */
static void* wasm_arr_get(void* arr, size_t idx) {
  if (!arr) return NULL;
  TLObjKind ok = obj_kind_of(arr);
  if (ok == TL_OBJ_NUM_ARRAY) return _tl_box_double(((TLNumArray*)arr)->data[idx]);
  if (ok == TL_OBJ_ARRAY) return ((TLArray*)arr)->data[idx];
  return NULL;
}

void* Array_reverse(void* arr) {
  if (!arr) return array_alloc(0);
  TLObjKind ok = obj_kind_of(arr);
  size_t n = array_len_u(arr);
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* src = (TLNumArray*)arr;
    TLNumArray* out = num_array_alloc(n);
    for (size_t i = 0; i < n; i++) out->data[i] = src->data[n - 1u - i];
    return out;
  }
  TLArray* out = array_alloc(n);
  for (size_t i = 0; i < n; i++) out->data[i] = wasm_arr_get(arr, n - 1u - i);
  return out;
}

double Array_indexOf(void* arr, void* val) {
  if (!arr) return -1.0;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    if (_tl_eq_any(wasm_arr_get(arr, i), val)) return (double)i;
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
    void* el = wasm_arr_get(arr, i);
    void* a[1] = { el };
    if (_tl_unbox_bool(_tl_call_closure_argv(pred, 1, a))) return el;
  }
  return NULL;
}

bool Array_some(void* arr, void* pred) {
  if (!arr || !pred) return false;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    void* a[1] = { wasm_arr_get(arr, i) };
    if (_tl_unbox_bool(_tl_call_closure_argv(pred, 1, a))) return true;
  }
  return false;
}

bool Array_every(void* arr, void* pred) {
  if (!arr || !pred) return true;
  size_t n = array_len_u(arr);
  for (size_t i = 0; i < n; i++) {
    void* a[1] = { wasm_arr_get(arr, i) };
    if (!_tl_unbox_bool(_tl_call_closure_argv(pred, 1, a))) return false;
  }
  return true;
}

void* Array_flatMap(void* arr, void* fn) {
  return flatMap(arr, fn);
}

void* Array_sort(void* arr) {
  if (!arr) return array_alloc(0);
  TLObjKind ok = obj_kind_of(arr);
  size_t n = array_len_u(arr);
  if (ok == TL_OBJ_NUM_ARRAY) {
    TLNumArray* src = (TLNumArray*)arr;
    TLNumArray* out = num_array_alloc(n);
    for (size_t i = 0; i < n; i++) out->data[i] = src->data[i];
    for (size_t i = 1; i < n; i++) {
      double key = out->data[i];
      size_t j = i;
      while (j > 0u && out->data[j - 1u] > key) {
        out->data[j] = out->data[j - 1u];
        j--;
      }
      out->data[j] = key;
    }
    return out;
  }
  TLArray* out = array_alloc(n);
  for (size_t i = 0; i < n; i++) out->data[i] = wasm_arr_get(arr, i);
  for (size_t i = 1; i < n; i++) {
    void* key = out->data[i];
    size_t j = i;
    while (j > 0u) {
      void* prev = out->data[j - 1u];
      bool gt = false;
      if (prev && key && obj_kind_of(prev) == TL_OBJ_DOUBLE && obj_kind_of(key) == TL_OBJ_DOUBLE) {
        gt = ((TLBoxDouble*)prev)->value > ((TLBoxDouble*)key)->value;
      } else {
        gt = strcmp(_tl_any_to_string(prev), _tl_any_to_string(key)) > 0;
      }
      if (!gt) break;
      out->data[j] = prev;
      j--;
    }
    out->data[j] = key;
  }
  return out;
}

void* Array_range(double start, double end) {
  int64_t s = (int64_t)start;
  int64_t e = (int64_t)end;
  if (e <= s) return num_array_alloc(0);
  size_t n = (size_t)(e - s);
  TLNumArray* out = num_array_alloc(n);
  for (size_t i = 0; i < n; i++) out->data[i] = (double)(s + (int64_t)i);
  return out;
}

/* --- Extended String --- */
char* String_repeat(const char* s, double count) {
  if (!s) return tl_strdup("");
  int64_t n = (int64_t)count;
  if (n <= 0) return tl_strdup("");
  size_t slen = strlen(s);
  if (slen == 0u) return tl_strdup("");
  size_t total = slen * (size_t)n;
  char* out = (char*)malloc(total + 1u);
  for (int64_t i = 0; i < n; i++) tl_memcpy(out + ((size_t)i * slen), s, slen);
  out[total] = '\0';
  return out;
}

char* String_padStart(const char* s, double target_len, const char* pad) {
  if (!s) s = "";
  if (!pad || pad[0] == '\0') pad = " ";
  size_t slen = strlen(s);
  int64_t tgt = (int64_t)target_len;
  if (tgt <= (int64_t)slen) return tl_strdup(s);
  size_t need = (size_t)(tgt - (int64_t)slen);
  size_t plen = strlen(pad);
  char* out = (char*)malloc((size_t)tgt + 1u);
  for (size_t i = 0; i < need; i++) out[i] = pad[i % plen];
  tl_memcpy(out + need, s, slen);
  out[tgt] = '\0';
  return out;
}

char* String_padEnd(const char* s, double target_len, const char* pad) {
  if (!s) s = "";
  if (!pad || pad[0] == '\0') pad = " ";
  size_t slen = strlen(s);
  int64_t tgt = (int64_t)target_len;
  if (tgt <= (int64_t)slen) return tl_strdup(s);
  size_t need = (size_t)(tgt - (int64_t)slen);
  size_t plen = strlen(pad);
  char* out = (char*)malloc((size_t)tgt + 1u);
  tl_memcpy(out, s, slen);
  for (size_t i = 0; i < need; i++) out[slen + i] = pad[i % plen];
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
    if (tl_strncmp(s + idx, needle, nlen) == 0) return (double)idx;
  }
  return -1.0;
}

char* String_replaceAll(const char* s, const char* search, const char* replacement) {
  if (!s) return tl_strdup("");
  if (!search) search = "";
  if (!replacement) replacement = "";
  size_t qlen = strlen(search);
  size_t rlen = strlen(replacement);
  if (qlen == 0u) {
    size_t slen = strlen(s);
    char* out = (char*)malloc(slen + (slen + 1u) * rlen + 1u);
    size_t pos = 0u;
    for (size_t i = 0; i < slen; i++) {
      if (rlen > 0u) { tl_memcpy(out + pos, replacement, rlen); pos += rlen; }
      out[pos++] = s[i];
    }
    if (rlen > 0u) { tl_memcpy(out + pos, replacement, rlen); pos += rlen; }
    out[pos] = '\0';
    return out;
  }
  size_t count = 0u;
  const char* p = s;
  while ((p = tl_strstr(p, search)) != NULL) { count++; p += qlen; }
  if (count == 0u) return tl_strdup(s);
  size_t slen = strlen(s);
  char* out = (char*)malloc(slen + count * rlen - count * qlen + 1u);
  const char* cur = s;
  size_t pos = 0u;
  for (;;) {
    const char* hit = tl_strstr(cur, search);
    if (!hit) {
      size_t tail = strlen(cur);
      if (tail > 0u) { tl_memcpy(out + pos, cur, tail); pos += tail; }
      break;
    }
    size_t seg = (size_t)(hit - cur);
    if (seg > 0u) { tl_memcpy(out + pos, cur, seg); pos += seg; }
    if (rlen > 0u) { tl_memcpy(out + pos, replacement, rlen); pos += rlen; }
    cur = hit + qlen;
  }
  out[pos] = '\0';
  return out;
}

bool String_isEmpty(const char* s) {
  return !s || s[0] == '\0';
}

/* --- Map & Set (freestanding insertion-order hash table) --- */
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
  int32_t* buckets;
  size_t bucket_cap;
} TLMap;

static uint64_t wasm_fnv1a(const char* s) {
  uint64_t h = 14695981039346656037ULL;
  if (!s) return h;
  while (*s) {
    h ^= (unsigned char)*s++;
    h *= 1099511628211ULL;
  }
  return h;
}

static void wasm_map_rehash(TLMap* m, size_t new_cap) {
  int32_t* nb = (int32_t*)malloc(new_cap * sizeof(int32_t));
  for (size_t i = 0; i < new_cap; i++) nb[i] = -1;
  size_t mask = new_cap - 1u;
  for (size_t i = 0; i < m->entry_len; i++) {
    if (!m->entries[i].alive) continue;
    size_t slot = (size_t)(wasm_fnv1a(m->entries[i].key) & mask);
    while (nb[slot] != -1) slot = (slot + 1u) & mask;
    nb[slot] = (int32_t)i;
  }
  m->buckets = nb;
  m->bucket_cap = new_cap;
}

void* Map_new(void) {
  TLMap* m = (TLMap*)malloc(sizeof(TLMap));
  m->bucket_cap = 16u;
  m->buckets = (int32_t*)malloc(m->bucket_cap * sizeof(int32_t));
  for (size_t i = 0; i < m->bucket_cap; i++) m->buckets[i] = -1;
  m->entry_cap = 8u;
  m->entries = (TLMapEntry*)malloc(m->entry_cap * sizeof(TLMapEntry));
  m->entry_len = 0u;
  m->live_count = 0u;
  obj_register(m, TL_OBJ_MAP);
  return m;
}

static int32_t wasm_map_find(const TLMap* m, const char* key, size_t* out_bucket) {
  size_t mask = m->bucket_cap - 1u;
  size_t slot = (size_t)(wasm_fnv1a(key) & mask);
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
  if ((m->entry_len + 1u) * 10u >= m->bucket_cap * 7u) wasm_map_rehash(m, m->bucket_cap * 2u);
  size_t bucket = 0u;
  int32_t idx = wasm_map_find(m, key, &bucket);
  if (idx >= 0) { m->entries[idx].val = val; return map; }
  if (m->entry_len >= m->entry_cap) {
    size_t ncap = m->entry_cap * 2u;
    TLMapEntry* ne = (TLMapEntry*)malloc(ncap * sizeof(TLMapEntry));
    tl_memcpy(ne, m->entries, m->entry_len * sizeof(TLMapEntry));
    m->entries = ne;
    m->entry_cap = ncap;
  }
  int32_t new_idx = (int32_t)m->entry_len++;
  m->entries[new_idx].key = tl_strdup(key);
  m->entries[new_idx].val = val;
  m->entries[new_idx].alive = 1u;
  m->buckets[bucket] = new_idx;
  m->live_count++;
  return map;
}

void* Map_get(void* map, const char* key) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return NULL;
  if (!key) key = "";
  int32_t idx = wasm_map_find((const TLMap*)map, key, NULL);
  return idx >= 0 ? ((TLMap*)map)->entries[idx].val : NULL;
}

bool Map_has(void* map, const char* key) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return false;
  if (!key) key = "";
  return wasm_map_find((const TLMap*)map, key, NULL) >= 0;
}

bool Map_delete(void* map, const char* key) {
  if (!map || obj_kind_of(map) != TL_OBJ_MAP) return false;
  if (!key) key = "";
  TLMap* m = (TLMap*)map;
  size_t bucket = 0u;
  int32_t idx = wasm_map_find(m, key, &bucket);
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
    if (m->entries[i].alive) out->data[pos++] = tl_strdup(m->entries[i].key);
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
    pair->data[0] = tl_strdup(m->entries[i].key);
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
  m->entry_len = 0u;
  m->live_count = 0u;
  for (size_t i = 0; i < m->bucket_cap; i++) m->buckets[i] = -1;
}

static char* wasm_set_key(void* val) {
  if (!val) return tl_strdup("n:");
  TLObjKind k = obj_kind_of(val);
  if (k == TL_OBJ_DOUBLE) return concat("d:", to_string(((TLBoxDouble*)val)->value));
  if (k == TL_OBJ_BOOL) return ((TLBoxBool*)val)->value ? tl_strdup("b:1") : tl_strdup("b:0");
  if (k == TL_OBJ_NONE) return concat("s:", (const char*)val);
  return concat("o:", _tl_any_to_string(val));
}

typedef struct {
  TLMap* inner;
} TLSet;

void* Set_new(void) {
  TLSet* s = (TLSet*)malloc(sizeof(TLSet));
  s->inner = (TLMap*)Map_new();
  obj_register(s, TL_OBJ_SET);
  return s;
}

void* Set_add(void* set, void* val) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return set;
  Map_set(((TLSet*)set)->inner, wasm_set_key(val), val);
  return set;
}

bool Set_has(void* set, void* val) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return false;
  return Map_has(((TLSet*)set)->inner, wasm_set_key(val));
}

bool Set_delete(void* set, void* val) {
  if (!set || obj_kind_of(set) != TL_OBJ_SET) return false;
  return Map_delete(((TLSet*)set)->inner, wasm_set_key(val));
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

/* --- Freestanding JSON parser & serializer --- */
typedef struct {
  char* buf;
  size_t len;
  size_t cap;
} WasmSB;

static void wsb_grow(WasmSB* sb, size_t extra) {
  if (sb->len + extra + 1u <= sb->cap) return;
  size_t ncap = sb->cap ? sb->cap * 2u : 64u;
  while (ncap < sb->len + extra + 1u) ncap *= 2u;
  char* nb = (char*)malloc(ncap);
  if (sb->buf && sb->len > 0u) tl_memcpy(nb, sb->buf, sb->len);
  nb[sb->len] = '\0';
  sb->buf = nb;
  sb->cap = ncap;
}

static void wsb_ch(WasmSB* sb, char c) {
  wsb_grow(sb, 1u);
  sb->buf[sb->len++] = c;
  sb->buf[sb->len] = '\0';
}

static void wsb_str(WasmSB* sb, const char* s) {
  if (!s) return;
  size_t n = strlen(s);
  wsb_grow(sb, n);
  tl_memcpy(sb->buf + sb->len, s, n);
  sb->len += n;
  sb->buf[sb->len] = '\0';
}

static void wjson_esc(WasmSB* sb, const char* s) {
  wsb_ch(sb, '"');
  if (s) {
    while (*s) {
      unsigned char c = (unsigned char)*s++;
      if (c == '"') wsb_str(sb, "\\\"");
      else if (c == '\\') wsb_str(sb, "\\\\");
      else if (c == '\b') wsb_str(sb, "\\b");
      else if (c == '\f') wsb_str(sb, "\\f");
      else if (c == '\n') wsb_str(sb, "\\n");
      else if (c == '\r') wsb_str(sb, "\\r");
      else if (c == '\t') wsb_str(sb, "\\t");
      else wsb_ch(sb, (char)c);
    }
  }
  wsb_ch(sb, '"');
}

static void wjson_val(WasmSB* sb, void* val) {
  if (!val) { wsb_str(sb, "null"); return; }
  TLObjKind k = obj_kind_of(val);
  if (k == TL_OBJ_DOUBLE) {
    double d = ((TLBoxDouble*)val)->value;
    if (d != d) wsb_str(sb, "null");
    else wsb_str(sb, to_string(d));
    return;
  }
  if (k == TL_OBJ_BOOL) { wsb_str(sb, ((TLBoxBool*)val)->value ? "true" : "false"); return; }
  if (k == TL_OBJ_CELL) { wjson_val(sb, ((TLCell*)val)->value); return; }
  if (k == TL_OBJ_NONE) { wjson_esc(sb, (const char*)val); return; }
  if (k == TL_OBJ_ARRAY) {
    TLArray* a = (TLArray*)val;
    wsb_ch(sb, '[');
    for (int32_t i = 0; i < a->len; i++) {
      if (i > 0) wsb_ch(sb, ',');
      wjson_val(sb, a->data ? a->data[i] : NULL);
    }
    wsb_ch(sb, ']');
    return;
  }
  if (k == TL_OBJ_NUM_ARRAY) {
    TLNumArray* a = (TLNumArray*)val;
    wsb_ch(sb, '[');
    for (int32_t i = 0; i < a->len; i++) {
      if (i > 0) wsb_ch(sb, ',');
      wsb_str(sb, to_string(a->data ? a->data[i] : 0.0));
    }
    wsb_ch(sb, ']');
    return;
  }
  if (k == TL_OBJ_RECORD) {
    TLRecord* r = (TLRecord*)val;
    wsb_ch(sb, '{');
    for (size_t i = 0; i < r->len; i++) {
      if (i > 0) wsb_ch(sb, ',');
      wjson_esc(sb, r->entries[i].key);
      wsb_ch(sb, ':');
      wjson_val(sb, r->entries[i].val);
    }
    wsb_ch(sb, '}');
    return;
  }
  if (k == TL_OBJ_MAP) {
    TLMap* m = (TLMap*)val;
    wsb_ch(sb, '{');
    bool first = true;
    for (size_t i = 0; i < m->entry_len; i++) {
      if (!m->entries[i].alive) continue;
      if (!first) wsb_ch(sb, ',');
      first = false;
      wjson_esc(sb, m->entries[i].key);
      wsb_ch(sb, ':');
      wjson_val(sb, m->entries[i].val);
    }
    wsb_ch(sb, '}');
    return;
  }
  if (k == TL_OBJ_SET) { wjson_val(sb, Set_values(val)); return; }
  wsb_str(sb, "null");
}

char* JSON_stringify(void* val) {
  WasmSB sb = { NULL, 0u, 0u };
  wjson_val(&sb, val);
  return sb.buf ? sb.buf : tl_strdup("null");
}

typedef struct { const char* s; size_t pos; size_t len; bool ok; } WasmJP;

static void wjp_ws(WasmJP* p) {
  while (p->pos < p->len) {
    char c = p->s[p->pos];
    if (c == ' ' || c == '\t' || c == '\r' || c == '\n') p->pos++;
    else break;
  }
}

static char* wjp_str(WasmJP* p) {
  wjp_ws(p);
  if (p->pos >= p->len || p->s[p->pos] != '"') { p->ok = false; return tl_strdup(""); }
  p->pos++;
  WasmSB sb = { NULL, 0u, 0u };
  while (p->pos < p->len) {
    char c = p->s[p->pos++];
    if (c == '"') return sb.buf ? sb.buf : tl_strdup("");
    if (c == '\\' && p->pos < p->len) {
      char e = p->s[p->pos++];
      if (e == '"' || e == '\\' || e == '/') wsb_ch(&sb, e);
      else if (e == 'b') wsb_ch(&sb, '\b');
      else if (e == 'f') wsb_ch(&sb, '\f');
      else if (e == 'n') wsb_ch(&sb, '\n');
      else if (e == 'r') wsb_ch(&sb, '\r');
      else if (e == 't') wsb_ch(&sb, '\t');
      else wsb_ch(&sb, e);
    } else {
      wsb_ch(&sb, c);
    }
  }
  p->ok = false;
  return tl_strdup("");
}

static void* wjp_val(WasmJP* p) {
  wjp_ws(p);
  if (!p->ok || p->pos >= p->len) { p->ok = false; return NULL; }
  char c = p->s[p->pos];
  if (c == '"') return wjp_str(p);
  if (c == 't' && p->pos + 4u <= p->len && tl_strncmp(p->s + p->pos, "true", 4u) == 0) {
    p->pos += 4u; return _tl_box_bool(true);
  }
  if (c == 'f' && p->pos + 5u <= p->len && tl_strncmp(p->s + p->pos, "false", 5u) == 0) {
    p->pos += 5u; return _tl_box_bool(false);
  }
  if (c == 'n' && p->pos + 4u <= p->len && tl_strncmp(p->s + p->pos, "null", 4u) == 0) {
    p->pos += 4u; return NULL;
  }
  if (c == '[') {
    p->pos++;
    TLArray* arr = array_alloc(0);
    wjp_ws(p);
    if (p->pos < p->len && p->s[p->pos] == ']') { p->pos++; return arr; }
    for (;;) {
      void* el = wjp_val(p);
      if (!p->ok) return arr;
      array_append_in_place(arr, el);
      wjp_ws(p);
      if (p->pos < p->len && p->s[p->pos] == ',') { p->pos++; continue; }
      if (p->pos < p->len && p->s[p->pos] == ']') { p->pos++; break; }
      p->ok = false; break;
    }
    return arr;
  }
  if (c == '{') {
    p->pos++;
    void* rec = _tl_record_new();
    wjp_ws(p);
    if (p->pos < p->len && p->s[p->pos] == '}') { p->pos++; return rec; }
    for (;;) {
      char* k = wjp_str(p);
      if (!p->ok) return rec;
      wjp_ws(p);
      if (p->pos >= p->len || p->s[p->pos] != ':') { p->ok = false; return rec; }
      p->pos++;
      void* v = wjp_val(p);
      if (!p->ok) return rec;
      _tl_record_set(rec, k, v);
      wjp_ws(p);
      if (p->pos < p->len && p->s[p->pos] == ',') { p->pos++; continue; }
      if (p->pos < p->len && p->s[p->pos] == '}') { p->pos++; break; }
      p->ok = false; break;
    }
    return rec;
  }
  if (c == '-' || (c >= '0' && c <= '9')) {
    size_t start = p->pos;
    if (p->s[p->pos] == '-') p->pos++;
    while (p->pos < p->len && p->s[p->pos] >= '0' && p->s[p->pos] <= '9') p->pos++;
    if (p->pos < p->len && p->s[p->pos] == '.') {
      p->pos++;
      while (p->pos < p->len && p->s[p->pos] >= '0' && p->s[p->pos] <= '9') p->pos++;
    }
    if (p->pos < p->len && (p->s[p->pos] == 'e' || p->s[p->pos] == 'E')) {
      p->pos++;
      if (p->pos < p->len && (p->s[p->pos] == '+' || p->s[p->pos] == '-')) p->pos++;
      while (p->pos < p->len && p->s[p->pos] >= '0' && p->s[p->pos] <= '9') p->pos++;
    }
    size_t nlen = p->pos - start;
    char* tmp = (char*)malloc(nlen + 1u);
    tl_memcpy(tmp, p->s + start, nlen);
    tmp[nlen] = '\0';
    return _tl_box_double(parse_float(tmp));
  }
  p->ok = false;
  return NULL;
}

void* JSON_parse(const char* src) {
  if (!src) return NULL;
  WasmJP p = { src, 0u, strlen(src), true };
  void* val = wjp_val(&p);
  return p.ok ? val : NULL;
}

/* ============================================================================
 * Network I/O (Net.*), HTTP/1.1 (HTTP.*), and OS.sleep (Freestanding WASM)
 * ============================================================================ */

static char* w_strdup_range(const char* s, size_t n) {
  char* out = (char*)malloc(n + 1u);
  if (n > 0u && s) tl_memcpy(out, s, n);
  out[n] = '\0';
  return out;
}

static char* w_strdup_lower_range(const char* s, size_t n) {
  char* out = (char*)malloc(n + 1u);
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c >= 'A' && c <= 'Z') c = (unsigned char)(c - 'A' + 'a');
    out[i] = (char)c;
  }
  out[n] = '\0';
  return out;
}

static bool w_is_unreserved(unsigned char b) {
  return (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') ||
         b == '-' || b == '_' || b == '.' || b == '~';
}

static int w_hex_digit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

static char* w_net_take_copy(int32_t n) {
  if (n <= 0) return tl_strdup("");
  char* buf = (char*)malloc((size_t)n + 1u);
  int32_t got = _tl_host_net_copy(buf, n);
  if (got < 0) got = 0;
  if (got > n) got = n;
  buf[got] = '\0';
  return buf;
}

void OS_sleep(double ms) {
  if (ms > 0.0) _tl_host_sleep(ms);
}

double Net_connect(const char* host, double port) {
  const char* h = host ? host : "";
  return (double)_tl_host_net_connect(h, (int32_t)strlen(h), (int32_t)port);
}

double Net_listen(double port) {
  return (double)_tl_host_net_listen((int32_t)port);
}

double Net_accept(double server_sock) {
  return (double)_tl_host_net_accept((int32_t)server_sock);
}

double Net_send(double sock, const char* data) {
  const char* d = data ? data : "";
  return (double)_tl_host_net_send((int32_t)sock, d, (int32_t)strlen(d));
}

char* Net_recv(double sock, double max_bytes) {
  int32_t n = _tl_host_net_recv_len((int32_t)sock, (int32_t)max_bytes);
  return w_net_take_copy(n);
}

char* Net_recvAll(double sock, double max_bytes) {
  int32_t n = _tl_host_net_recv_all_len((int32_t)sock, (int32_t)max_bytes);
  return w_net_take_copy(n);
}

void Net_close(double sock) {
  _tl_host_net_close((int32_t)sock);
}

double Net_localPort(double sock) {
  return (double)_tl_host_net_local_port((int32_t)sock);
}

bool Net_setTimeout(double sock, double ms) {
  return _tl_host_net_set_timeout((int32_t)sock, (int32_t)ms) != 0;
}

char* Net_resolve(const char* host) {
  const char* h = host ? host : "";
  int32_t n = _tl_host_net_resolve_len(h, (int32_t)strlen(h));
  return w_net_take_copy(n);
}

char* Net_lastError(void) {
  int32_t n = _tl_host_net_last_error_len();
  return w_net_take_copy(n);
}

void* Net_parseUrl(const char* raw_url) {
  char* protocol = tl_strdup("");
  char* host = tl_strdup("");
  int32_t port = 0;
  char* path = tl_strdup("/");
  char* query = tl_strdup("");

  if (raw_url) {
    const char* s = raw_url;
    while (*s == ' ' || *s == '\t') s++;
    size_t slen = strlen(s);
    while (slen > 0u && (s[slen - 1u] == ' ' || s[slen - 1u] == '\t' || s[slen - 1u] == '\r' || s[slen - 1u] == '\n')) {
      slen--;
    }
    const char* proto_sep = NULL;
    for (size_t i = 0; i + 2u < slen; i++) {
      if (s[i] == ':' && s[i + 1u] == '/' && s[i + 2u] == '/') {
        proto_sep = s + i;
        break;
      }
    }
    if (proto_sep) {
      size_t plen = (size_t)(proto_sep - s);
      protocol = w_strdup_lower_range(s, plen);
      s = proto_sep + 3u;
      slen = slen - plen - 3u;
    }
    for (size_t i = 0; i < slen; i++) {
      if (s[i] == '#') { slen = i; break; }
    }
    size_t qpos = slen;
    for (size_t i = 0; i < slen; i++) {
      if (s[i] == '?') { qpos = i; break; }
    }
    if (qpos < slen) {
      query = w_strdup_range(s + qpos + 1u, slen - qpos - 1u);
      slen = qpos;
    }
    size_t slash_pos = slen;
    for (size_t i = 0; i < slen; i++) {
      if (s[i] == '/') { slash_pos = i; break; }
    }
    if (slash_pos < slen) {
      path = w_strdup_range(s + slash_pos, slen - slash_pos);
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
    if (auth_len > 0u && auth[0] == '[') {
      size_t cb = auth_len;
      for (size_t i = 1; i < auth_len; i++) {
        if (auth[i] == ']') { cb = i; break; }
      }
      if (cb < auth_len) {
        host = w_strdup_range(auth + 1u, cb - 1u);
        if (cb + 1u < auth_len && auth[cb + 1u] == ':') {
          port = (int32_t)parse_int(auth + cb + 2u);
        }
      } else {
        host = w_strdup_range(auth, auth_len);
      }
    } else {
      size_t colon = auth_len;
      for (size_t i = auth_len; i > 0u; i--) {
        if (auth[i - 1u] == ':') { colon = i - 1u; break; }
      }
      if (colon < auth_len) {
        host = w_strdup_range(auth, colon);
        char* pstr = w_strdup_range(auth + colon + 1u, auth_len - colon - 1u);
        int32_t p = (int32_t)parse_int(pstr);
        if (p > 0) port = p;
      } else {
        host = w_strdup_range(auth, auth_len);
      }
    }
    if (port <= 0) {
      if (strcmp(protocol, "https") == 0 || strcmp(protocol, "wss") == 0) port = 443;
      else if (strcmp(protocol, "http") == 0 || strcmp(protocol, "ws") == 0) port = 80;
    }
  }

  void* rec = _tl_record_new();
  _tl_record_set(rec, "protocol", protocol);
  _tl_record_set(rec, "host", host);
  _tl_record_set(rec, "port", _tl_box_double((double)port));
  _tl_record_set(rec, "path", path);
  _tl_record_set(rec, "query", query);
  return rec;
}

char* HTTP_urlEncode(const char* s) {
  if (!s) return tl_strdup("");
  static const char hex[] = "0123456789ABCDEF";
  WasmSB sb = { NULL, 0u, 0u };
  for (const unsigned char* p = (const unsigned char*)s; *p; p++) {
    unsigned char c = *p;
    if (w_is_unreserved(c)) {
      wsb_ch(&sb, (char)c);
    } else {
      wsb_ch(&sb, '%');
      wsb_ch(&sb, hex[(c >> 4) & 0x0f]);
      wsb_ch(&sb, hex[c & 0x0f]);
    }
  }
  return sb.buf ? sb.buf : tl_strdup("");
}

char* HTTP_urlDecode(const char* s) {
  if (!s) return tl_strdup("");
  WasmSB sb = { NULL, 0u, 0u };
  size_t n = strlen(s);
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    if (c == '+') {
      wsb_ch(&sb, ' ');
    } else if (c == '%' && i + 2u < n) {
      int h1 = w_hex_digit(s[i + 1u]);
      int h2 = w_hex_digit(s[i + 2u]);
      if (h1 >= 0 && h2 >= 0) {
        wsb_ch(&sb, (char)((h1 << 4) | h2));
        i += 2u;
      } else {
        wsb_ch(&sb, c);
      }
    } else {
      wsb_ch(&sb, c);
    }
  }
  return sb.buf ? sb.buf : tl_strdup("");
}

static void* w_headers_array_to_map(void* arr_obj) {
  void* m = Map_new();
  if (!arr_obj || obj_kind_of(arr_obj) != TL_OBJ_ARRAY) return m;
  TLArray* arr = (TLArray*)arr_obj;
  for (int32_t i = 0; i < arr->len; i++) {
    void* pair_obj = arr->data[i];
    if (!pair_obj || obj_kind_of(pair_obj) != TL_OBJ_ARRAY) continue;
    TLArray* pair = (TLArray*)pair_obj;
    if (pair->len >= 2 && pair->data[0]) {
      Map_set(m, (const char*)pair->data[0], pair->data[1] ? pair->data[1] : tl_strdup(""));
    }
  }
  return m;
}

static void* w_parse_http_response_json(const char* json_text) {
  void* raw = (json_text && json_text[0]) ? JSON_parse(json_text) : NULL;
  void* rec = _tl_record_new();
  if (!raw || obj_kind_of(raw) != TL_OBJ_RECORD) {
    _tl_record_set(rec, "status", _tl_box_double(0.0));
    _tl_record_set(rec, "ok", _tl_box_bool(false));
    _tl_record_set(rec, "body", tl_strdup(""));
    _tl_record_set(rec, "headers", Map_new());
    _tl_record_set(rec, "error", tl_strdup("HTTP host unavailable"));
    return rec;
  }
  _tl_record_set(rec, "status", _tl_record_get(raw, "status"));
  _tl_record_set(rec, "ok", _tl_record_get(raw, "ok"));
  _tl_record_set(rec, "body", _tl_record_get(raw, "body"));
  _tl_record_set(rec, "headers", w_headers_array_to_map(_tl_record_get(raw, "headers")));
  _tl_record_set(rec, "error", _tl_record_get(raw, "error"));
  return rec;
}

static void* w_parse_http_request_json(const char* json_text) {
  void* raw = (json_text && json_text[0]) ? JSON_parse(json_text) : NULL;
  void* rec = _tl_record_new();
  if (!raw || obj_kind_of(raw) != TL_OBJ_RECORD) {
    _tl_record_set(rec, "method", tl_strdup(""));
    _tl_record_set(rec, "path", tl_strdup(""));
    _tl_record_set(rec, "query", tl_strdup(""));
    _tl_record_set(rec, "version", tl_strdup(""));
    _tl_record_set(rec, "headers", Map_new());
    _tl_record_set(rec, "body", tl_strdup(""));
    _tl_record_set(rec, "error", tl_strdup("HTTP server unavailable"));
    return rec;
  }
  _tl_record_set(rec, "method", _tl_record_get(raw, "method"));
  _tl_record_set(rec, "path", _tl_record_get(raw, "path"));
  _tl_record_set(rec, "query", _tl_record_get(raw, "query"));
  _tl_record_set(rec, "version", _tl_record_get(raw, "version"));
  _tl_record_set(rec, "headers", w_headers_array_to_map(_tl_record_get(raw, "headers")));
  _tl_record_set(rec, "body", _tl_record_get(raw, "body"));
  _tl_record_set(rec, "error", _tl_record_get(raw, "error"));
  return rec;
}

void* HTTP_request(const char* method, const char* url, void* headers, const char* body) {
  const char* m = method ? method : "GET";
  const char* u = url ? url : "";
  const char* b = body ? body : "";
  const char* hj = headers ? JSON_stringify(headers) : "{}";
  if (!hj) hj = "{}";
  int32_t n = _tl_host_http_request_json(
    m, (int32_t)strlen(m),
    u, (int32_t)strlen(u),
    hj, (int32_t)strlen(hj),
    b, (int32_t)strlen(b)
  );
  char* json_text = w_net_take_copy(n);
  return w_parse_http_response_json(json_text);
}

void* HTTP_get(const char* url) {
  return HTTP_request("GET", url, NULL, "");
}

void* HTTP_post(const char* url, const char* body) {
  return HTTP_request("POST", url, NULL, body ? body : "");
}

void* HTTP_readRequest(double sock) {
  int32_t n = _tl_host_http_read_request_json((int32_t)sock);
  char* json_text = w_net_take_copy(n);
  return w_parse_http_request_json(json_text);
}

bool HTTP_writeResponse(double sock, double status, const char* body, const char* content_type) {
  const char* b = body ? body : "";
  const char* ct = (content_type && content_type[0]) ? content_type : "text/plain; charset=utf-8";
  return _tl_host_http_write_response(
    (int32_t)sock, (int32_t)status, b, (int32_t)strlen(b), ct, (int32_t)strlen(ct)
  ) != 0;
}

/* ============================================================================
 * Pluggable Runtime VTable, Concurrency Modules & Loopback HTTP Serve/Fetch
 * ============================================================================ */

#define TL_RUNTIME_ABI_VERSION 1u

typedef struct TLRuntimeVTable {
  uint32_t version;
  const char* name;
  void* (*async_spawn)(void* fn);
  void* (*async_resolve)(void* val);
  void* (*async_await)(void* fut);
  void* (*async_block_on)(void* fut);
  void* (*async_all)(void* futures);
  void* (*async_race)(void* futures);
  void* (*async_sleep)(double ms);
  void* (*async_yield_now)(void);
  void* (*thread_spawn)(void* fn);
  void* (*thread_join)(void* handle);
  double (*thread_cpu_count)(void);
  double (*thread_current_id)(void);
  void (*thread_yield_now)(void);
  void* (*channel_unbounded)(void);
  void* (*channel_bounded)(double cap);
  bool (*channel_send)(void* ch, void* val);
  void* (*channel_recv)(void* ch);
  void* (*channel_try_recv)(void* ch);
  void (*channel_close)(void* ch);
  bool (*channel_is_closed)(void* ch);
  double (*channel_len)(void* ch);
  void* (*sync_new_mutex)(void* initial);
  void* (*sync_with_lock)(void* mutex, void* fn);
  void* (*sync_mutex_get)(void* mutex);
  void (*sync_mutex_set)(void* mutex, void* val);
  void* (*sync_mutex_update)(void* mutex, void* fn);
  void* (*sync_new_atomic)(double initial);
  double (*sync_atomic_load)(void* atomic);
  void (*sync_atomic_store)(void* atomic, double val);
  double (*sync_atomic_add)(void* atomic, double delta);
  bool (*sync_atomic_cas)(void* atomic, double expected, double desired);
  void* (*http_fetch)(const char* method, const char* url, void* headers, const char* body);
  void* (*http_serve_start)(double port, void* handler);
  void (*http_serve)(double port, void* handler);
  void (*http_stop_server)(void* server);
  double (*http_server_port)(void* server);
} TLRuntimeVTable;

typedef struct {
  bool done;
  void* value;
} TLWasmFuture;

typedef struct {
  void* result;
} TLWasmThread;

typedef struct TLWasmChanNode {
  void* val;
  struct TLWasmChanNode* next;
} TLWasmChanNode;

typedef struct {
  size_t capacity;
  bool closed;
  size_t len;
  TLWasmChanNode* head;
  TLWasmChanNode* tail;
} TLWasmChannel;

typedef struct {
  void* value;
} TLWasmMutex;

typedef struct {
  double value;
} TLWasmAtomic;

#define TL_WASM_MAX_HTTP_SERVERS 32

typedef struct {
  bool active;
  int32_t id;
  int32_t port;
  void* handler;
} TLWasmHttpServer;

static TLWasmHttpServer g_wasm_http_servers[TL_WASM_MAX_HTTP_SERVERS];
static int32_t g_wasm_next_srv_id = 1;

void* tl_runtime_promote_shared(void* val) {
  return val;
}

static void* w_coop_async_resolve(void* val) {
  TLWasmFuture* f = (TLWasmFuture*)malloc(sizeof(TLWasmFuture));
  f->done = true;
  f->value = val;
  obj_register(f, TL_OBJ_FUTURE);
  return f;
}

static void* w_coop_async_spawn(void* fn) {
  void* res = fn ? _tl_call_closure_argv(fn, 0, NULL) : NULL;
  return w_coop_async_resolve(res);
}

static void* w_coop_async_await(void* fut) {
  if (!fut || obj_kind_of(fut) != TL_OBJ_FUTURE) return fut;
  return ((TLWasmFuture*)fut)->value;
}

static void* w_coop_async_all(void* futures) {
  size_t n = array_len_u(futures);
  TLArray* out = array_alloc(n);
  if (futures && obj_kind_of(futures) == TL_OBJ_ARRAY) {
    TLArray* src = (TLArray*)futures;
    for (size_t i = 0; i < n; i++) {
      out->data[i] = w_coop_async_await(src->data[i]);
    }
  }
  return w_coop_async_resolve(out);
}

static void* w_coop_async_race(void* futures) {
  if (futures && obj_kind_of(futures) == TL_OBJ_ARRAY) {
    TLArray* src = (TLArray*)futures;
    if (src->len > 0) return w_coop_async_resolve(w_coop_async_await(src->data[0]));
  }
  return w_coop_async_resolve(NULL);
}

static void* w_coop_async_sleep(double ms) {
  if (ms > 0.0) _tl_host_sleep(ms);
  return w_coop_async_resolve(NULL);
}

static void* w_coop_async_yield_now(void) {
  return w_coop_async_resolve(NULL);
}

static void* w_coop_thread_spawn(void* fn) {
  TLWasmThread* t = (TLWasmThread*)malloc(sizeof(TLWasmThread));
  void* res = fn ? _tl_call_closure_argv(fn, 0, NULL) : NULL;
  t->result = Result_Ok(res);
  obj_register(t, TL_OBJ_THREAD);
  return t;
}

static void* w_coop_thread_join(void* handle) {
  if (!handle || obj_kind_of(handle) != TL_OBJ_THREAD) {
    return Result_Err(tl_strdup("Invalid ThreadHandle"));
  }
  return ((TLWasmThread*)handle)->result;
}

static double w_coop_thread_cpu_count(void) {
  int32_t c = _tl_host_thread_cpu_count();
  return c > 0 ? (double)c : 1.0;
}

static double w_coop_thread_current_id(void) { return 1.0; }
static void w_coop_thread_yield_now(void) {}

static void* w_coop_channel_new(size_t cap) {
  TLWasmChannel* ch = (TLWasmChannel*)malloc(sizeof(TLWasmChannel));
  ch->capacity = cap;
  ch->closed = false;
  ch->len = 0u;
  ch->head = NULL;
  ch->tail = NULL;
  obj_register(ch, TL_OBJ_CHANNEL);
  return ch;
}

static void* w_coop_channel_unbounded(void) { return w_coop_channel_new(0u); }
static void* w_coop_channel_bounded(double cap) {
  return w_coop_channel_new(cap >= 1.0 ? (size_t)cap : 1u);
}

static bool w_coop_channel_send(void* ch_ptr, void* val) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return false;
  TLWasmChannel* ch = (TLWasmChannel*)ch_ptr;
  if (ch->closed) return false;
  if (ch->capacity > 0u && ch->len >= ch->capacity) return false;
  TLWasmChanNode* node = (TLWasmChanNode*)malloc(sizeof(TLWasmChanNode));
  node->val = val;
  node->next = NULL;
  if (ch->tail) ch->tail->next = node;
  else ch->head = node;
  ch->tail = node;
  ch->len++;
  return true;
}

static void* w_coop_channel_try_recv(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return Option_None();
  TLWasmChannel* ch = (TLWasmChannel*)ch_ptr;
  if (!ch->head) return Option_None();
  TLWasmChanNode* node = ch->head;
  ch->head = node->next;
  if (!ch->head) ch->tail = NULL;
  ch->len--;
  return Option_Some(node->val);
}

static void w_coop_channel_close(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return;
  ((TLWasmChannel*)ch_ptr)->closed = true;
}

static bool w_coop_channel_is_closed(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return true;
  return ((TLWasmChannel*)ch_ptr)->closed;
}

static double w_coop_channel_len(void* ch_ptr) {
  if (!ch_ptr || obj_kind_of(ch_ptr) != TL_OBJ_CHANNEL) return 0.0;
  return (double)((TLWasmChannel*)ch_ptr)->len;
}

static void* w_coop_sync_new_mutex(void* initial) {
  TLWasmMutex* m = (TLWasmMutex*)malloc(sizeof(TLWasmMutex));
  m->value = initial;
  obj_register(m, TL_OBJ_MUTEX);
  return m;
}

static void* w_coop_sync_with_lock(void* m_ptr, void* fn) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX || !fn) return NULL;
  void* a[1] = { ((TLWasmMutex*)m_ptr)->value };
  return _tl_call_closure_argv(fn, 1, a);
}

static void* w_coop_sync_mutex_get(void* m_ptr) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX) return NULL;
  return ((TLWasmMutex*)m_ptr)->value;
}

static void w_coop_sync_mutex_set(void* m_ptr, void* val) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX) return;
  ((TLWasmMutex*)m_ptr)->value = val;
}

static void* w_coop_sync_mutex_update(void* m_ptr, void* fn) {
  if (!m_ptr || obj_kind_of(m_ptr) != TL_OBJ_MUTEX || !fn) return NULL;
  TLWasmMutex* m = (TLWasmMutex*)m_ptr;
  void* a[1] = { m->value };
  m->value = _tl_call_closure_argv(fn, 1, a);
  return m->value;
}

static void* w_coop_sync_new_atomic(double initial) {
  TLWasmAtomic* a = (TLWasmAtomic*)malloc(sizeof(TLWasmAtomic));
  a->value = initial;
  obj_register(a, TL_OBJ_ATOMIC);
  return a;
}

static double w_coop_sync_atomic_load(void* a_ptr) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return 0.0;
  return ((TLWasmAtomic*)a_ptr)->value;
}

static void w_coop_sync_atomic_store(void* a_ptr, double val) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return;
  ((TLWasmAtomic*)a_ptr)->value = val;
}

static double w_coop_sync_atomic_add(void* a_ptr, double delta) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return 0.0;
  TLWasmAtomic* a = (TLWasmAtomic*)a_ptr;
  a->value += delta;
  return a->value;
}

static bool w_coop_sync_atomic_cas(void* a_ptr, double expected, double desired) {
  if (!a_ptr || obj_kind_of(a_ptr) != TL_OBJ_ATOMIC) return false;
  TLWasmAtomic* a = (TLWasmAtomic*)a_ptr;
  if (a->value == expected) {
    a->value = desired;
    return true;
  }
  return false;
}

static void* w_coop_http_fetch(const char* method, const char* url, void* headers, const char* body) {
  return w_coop_async_resolve(HTTP_request(method, url, headers, body));
}

static void* w_make_http_server_rec(int32_t id, int32_t port) {
  void* rec = _tl_record_new();
  _tl_record_set(rec, "id", _tl_box_double((double)id));
  _tl_record_set(rec, "port", _tl_box_double((double)port));
  return rec;
}

static void* w_coop_http_serve_start(double port, void* handler) {
  int32_t sid = 0;
  for (int32_t i = 0; i < TL_WASM_MAX_HTTP_SERVERS; i++) {
    if (!g_wasm_http_servers[i].active) {
      sid = g_wasm_next_srv_id++;
      g_wasm_http_servers[i].active = true;
      g_wasm_http_servers[i].id = sid;
      g_wasm_http_servers[i].handler = handler;
      int32_t actual_port = _tl_host_http_serve_register(sid, (int32_t)port);
      g_wasm_http_servers[i].port = actual_port;
      return w_make_http_server_rec(sid, actual_port);
    }
  }
  return w_make_http_server_rec(0, 0);
}

static void w_coop_http_serve(double port, void* handler) {
  (void)w_coop_http_serve_start(port, handler);
}

static void w_coop_http_stop_server(void* server) {
  if (!server) return;
  void* idv = _tl_record_get(server, "id");
  int32_t sid = idv ? (int32_t)_tl_unbox_double(idv) : 0;
  for (int32_t i = 0; i < TL_WASM_MAX_HTTP_SERVERS; i++) {
    if (g_wasm_http_servers[i].active && g_wasm_http_servers[i].id == sid) {
      g_wasm_http_servers[i].active = false;
      g_wasm_http_servers[i].handler = NULL;
      _tl_host_http_serve_unregister(sid);
      break;
    }
  }
}

static double w_coop_http_server_port(void* server) {
  if (!server) return 0.0;
  void* pv = _tl_record_get(server, "port");
  return pv ? _tl_unbox_double(pv) : 0.0;
}

TL_EXPORT("_tl_wasm_handle_http")
int32_t _tl_wasm_handle_http(int32_t server_id, const char* req_json, int32_t req_len) {
  (void)req_len;
  void* handler = NULL;
  for (int32_t i = 0; i < TL_WASM_MAX_HTTP_SERVERS; i++) {
    if (g_wasm_http_servers[i].active && g_wasm_http_servers[i].id == server_id) {
      handler = g_wasm_http_servers[i].handler;
      break;
    }
  }
  if (!handler) {
    const char* nf = "Not Found";
    const char* ct = "text/plain; charset=utf-8";
    _tl_host_http_stage_response(404, nf, 9, ct, 24);
    return 404;
  }
  void* req = w_parse_http_request_json(req_json);
  void* a[1] = { req };
  void* res = _tl_call_closure_argv(handler, 1, a);
  int32_t status = 200;
  const char* body = "";
  const char* ct = "text/plain; charset=utf-8";
  if (res && obj_kind_of(res) == TL_OBJ_RECORD) {
    void* sv = _tl_record_get(res, "status");
    void* bv = _tl_record_get(res, "body");
    void* cv = _tl_record_get(res, "contentType");
    if (sv) status = (int32_t)_tl_unbox_double(sv);
    if (bv) body = _tl_any_to_string(bv);
    if (cv) ct = _tl_any_to_string(cv);
  }
  _tl_host_http_stage_response(status, body, (int32_t)strlen(body), ct, (int32_t)strlen(ct));
  return status;
}

static const TLRuntimeVTable g_wasm_default_vtable = {
  TL_RUNTIME_ABI_VERSION,
  "wasm-cooperative",
  w_coop_async_spawn,
  w_coop_async_resolve,
  w_coop_async_await,
  w_coop_async_await,
  w_coop_async_all,
  w_coop_async_race,
  w_coop_async_sleep,
  w_coop_async_yield_now,
  w_coop_thread_spawn,
  w_coop_thread_join,
  w_coop_thread_cpu_count,
  w_coop_thread_current_id,
  w_coop_thread_yield_now,
  w_coop_channel_unbounded,
  w_coop_channel_bounded,
  w_coop_channel_send,
  w_coop_channel_try_recv,
  w_coop_channel_try_recv,
  w_coop_channel_close,
  w_coop_channel_is_closed,
  w_coop_channel_len,
  w_coop_sync_new_mutex,
  w_coop_sync_with_lock,
  w_coop_sync_mutex_get,
  w_coop_sync_mutex_set,
  w_coop_sync_mutex_update,
  w_coop_sync_new_atomic,
  w_coop_sync_atomic_load,
  w_coop_sync_atomic_store,
  w_coop_sync_atomic_add,
  w_coop_sync_atomic_cas,
  w_coop_http_fetch,
  w_coop_http_serve_start,
  w_coop_http_serve,
  w_coop_http_stop_server,
  w_coop_http_server_port
};

static const TLRuntimeVTable* g_wasm_runtime = &g_wasm_default_vtable;

const TLRuntimeVTable* tl_runtime_default_cooperative(void) { return &g_wasm_default_vtable; }
void tl_runtime_register(const TLRuntimeVTable* vt) { g_wasm_runtime = vt ? vt : &g_wasm_default_vtable; }
const TLRuntimeVTable* tl_runtime_get(void) { return g_wasm_runtime ? g_wasm_runtime : &g_wasm_default_vtable; }

void* Async_spawn(void* fn) { return tl_runtime_get()->async_spawn(fn); }
void* Async_resolve(void* val) { return tl_runtime_get()->async_resolve(val); }
void* Async_await(void* fut) { return tl_runtime_get()->async_await(fut); }
void* Async_blockOn(void* fut) { return tl_runtime_get()->async_block_on(fut); }
void* Async_all(void* futures) { return tl_runtime_get()->async_all(futures); }
void* Async_race(void* futures) { return tl_runtime_get()->async_race(futures); }
void* Async_sleep(double ms) { return tl_runtime_get()->async_sleep(ms); }
void* Async_yieldNow(void) { return tl_runtime_get()->async_yield_now(); }

void* Thread_spawn(void* fn) { return tl_runtime_get()->thread_spawn(fn); }
void* Thread_join(void* handle) { return tl_runtime_get()->thread_join(handle); }
double Thread_cpuCount(void) { return tl_runtime_get()->thread_cpu_count(); }
double Thread_currentId(void) { return tl_runtime_get()->thread_current_id(); }
void Thread_yieldNow(void) { tl_runtime_get()->thread_yield_now(); }

void* Channel_unbounded(void) { return tl_runtime_get()->channel_unbounded(); }
void* Channel_bounded(double cap) { return tl_runtime_get()->channel_bounded(cap); }
bool Channel_send(void* ch, void* val) { return tl_runtime_get()->channel_send(ch, val); }
void* Channel_recv(void* ch) { return tl_runtime_get()->channel_recv(ch); }
void* Channel_tryRecv(void* ch) { return tl_runtime_get()->channel_try_recv(ch); }
void Channel_close(void* ch) { tl_runtime_get()->channel_close(ch); }
bool Channel_isClosed(void* ch) { return tl_runtime_get()->channel_is_closed(ch); }
double Channel_len(void* ch) { return tl_runtime_get()->channel_len(ch); }

void* Sync_newMutex(void* initial) { return tl_runtime_get()->sync_new_mutex(initial); }
void* Sync_withLock(void* mutex, void* fn) { return tl_runtime_get()->sync_with_lock(mutex, fn); }
void* Sync_get(void* mutex) { return tl_runtime_get()->sync_mutex_get(mutex); }
void Sync_set(void* mutex, void* val) { tl_runtime_get()->sync_mutex_set(mutex, val); }
void* Sync_update(void* mutex, void* fn) { return tl_runtime_get()->sync_mutex_update(mutex, fn); }
void* Sync_newAtomic(double initial) { return tl_runtime_get()->sync_new_atomic(initial); }
double Sync_load(void* atomic) { return tl_runtime_get()->sync_atomic_load(atomic); }
void Sync_store(void* atomic, double val) { tl_runtime_get()->sync_atomic_store(atomic, val); }
double Sync_add(void* atomic, double delta) { return tl_runtime_get()->sync_atomic_add(atomic, delta); }
bool Sync_compareAndSwap(void* atomic, double expected, double desired) { return tl_runtime_get()->sync_atomic_cas(atomic, expected, desired); }

void* HTTP_response(double status, const char* body, const char* content_type) {
  void* rec = _tl_record_new();
  _tl_record_set(rec, "status", _tl_box_double(status > 0.0 ? status : 200.0));
  _tl_record_set(rec, "body", tl_strdup(body ? body : ""));
  _tl_record_set(rec, "contentType", tl_strdup((content_type && content_type[0]) ? content_type : "text/plain; charset=utf-8"));
  return rec;
}
void* HTTP_text(double status, const char* body) { return HTTP_response(status, body, "text/plain; charset=utf-8"); }
void* HTTP_json(double status, const char* body) { return HTTP_response(status, body, "application/json; charset=utf-8"); }
void* HTTP_fetch(const char* url) { return tl_runtime_get()->http_fetch("GET", url, NULL, ""); }
void* HTTP_fetchWith(const char* method, const char* url, void* headers, const char* body) {
  return tl_runtime_get()->http_fetch(method, url, headers, body);
}
void HTTP_serve(double port, void* handler) { tl_runtime_get()->http_serve(port, handler); }
void* HTTP_serveAsync(double port, void* handler) { return tl_runtime_get()->http_serve_start(port, handler); }
void HTTP_stopServer(void* server) { tl_runtime_get()->http_stop_server(server); }
double HTTP_serverPort(void* server) { return tl_runtime_get()->http_server_port(server); }

/* ============================================================================
 * Freestanding Path, Base64, URL, and Time Standard Library Implementations
 * ============================================================================ */

static char* wasm_strdup_range(const char* s, size_t n) {
  char* out = (char*)malloc(n + 1u);
  if (n > 0u) tl_memcpy(out, s, n);
  out[n] = '\0';
  return out;
}

static const char* wasm_strchr_c(const char* s, char ch) {
  if (!s) return NULL;
  while (*s) {
    if (*s == ch) return s;
    s++;
  }
  return NULL;
}

static const char* wasm_strrchr_c(const char* s, char ch) {
  if (!s) return NULL;
  const char* last = NULL;
  while (*s) {
    if (*s == ch) last = s;
    s++;
  }
  return last;
}

static char* wasm_path_slashify(const char* p) {
  if (!p) return tl_strdup("");
  size_t n = strlen(p);
  char* out = (char*)malloc(n + 1u);
  for (size_t i = 0u; i < n; i++) out[i] = (p[i] == '\\') ? '/' : p[i];
  out[n] = '\0';
  return out;
}

char* Path_normalize(const char* p) {
  char* raw = wasm_path_slashify(p);
  size_t rlen = strlen(raw);
  if (rlen == 0u) return tl_strdup(".");
  bool is_abs = raw[0] == '/';
  bool trailing = rlen > 1u && raw[rlen - 1u] == '/';

  TLArray* parts = array_alloc(8u);
  size_t i = 0u;
  while (i <= rlen) {
    size_t st = i;
    while (i < rlen && raw[i] != '/') i++;
    size_t slen = i - st;
    if (slen > 0u) {
      if (slen == 1u && raw[st] == '.') {
        /* skip */
      } else if (slen == 2u && raw[st] == '.' && raw[st + 1u] == '.') {
        if (parts->len > 0 && strcmp((const char*)parts->data[parts->len - 1], "..") != 0) {
          parts->len--;
        } else if (!is_abs) {
          array_append_in_place(parts, tl_strdup(".."));
        }
      } else {
        array_append_in_place(parts, wasm_strdup_range(raw + st, slen));
      }
    }
    i++;
  }

  if (parts->len == 0) return tl_strdup(is_abs ? "/" : ".");

  WasmSB sb = { NULL, 0u, 0u };
  if (is_abs) wsb_ch(&sb, '/');
  for (int32_t k = 0; k < parts->len; k++) {
    if (k > 0) wsb_ch(&sb, '/');
    wsb_str(&sb, (const char*)parts->data[k]);
  }
  if (trailing && sb.len > 0u && sb.buf[sb.len - 1u] != '/') wsb_ch(&sb, '/');
  return sb.buf ? sb.buf : tl_strdup(".");
}

char* Path_joinAll(void* parts) {
  if (!parts || obj_kind_of(parts) != TL_OBJ_ARRAY) return tl_strdup(".");
  TLArray* a = (TLArray*)parts;
  WasmSB sb = { NULL, 0u, 0u };
  bool any = false;
  for (int32_t i = 0; i < a->len; i++) {
    void* elem = a->data ? a->data[i] : NULL;
    const char* s = elem ? _tl_any_to_string(elem) : "";
    if (s && s[0] != '\0') {
      if (any) wsb_ch(&sb, '/');
      wsb_str(&sb, s);
      any = true;
    }
  }
  return any && sb.buf ? Path_normalize(sb.buf) : tl_strdup(".");
}

char* Path_join(const char* a, const char* b) {
  const char* sa = a ? a : "";
  const char* sb_s = b ? b : "";
  if (sa[0] == '\0' && sb_s[0] == '\0') return tl_strdup(".");
  if (sa[0] == '\0') return Path_normalize(sb_s);
  if (sb_s[0] == '\0') return Path_normalize(sa);
  WasmSB buf = { NULL, 0u, 0u };
  wsb_str(&buf, sa);
  wsb_ch(&buf, '/');
  wsb_str(&buf, sb_s);
  return buf.buf ? Path_normalize(buf.buf) : tl_strdup(".");
}

bool Path_isAbsolute(const char* p) {
  if (!p || p[0] == '\0') return false;
  if (p[0] == '/') return true;
  bool is_alpha = (p[0] >= 'a' && p[0] <= 'z') || (p[0] >= 'A' && p[0] <= 'Z');
  if (is_alpha && p[1] == ':' && (p[2] == '/' || p[2] == '\\')) return true;
  return false;
}

char* Path_basename(const char* p) {
  char* r = wasm_path_slashify(p);
  size_t len = strlen(r);
  if (len == 0u) return tl_strdup("");
  while (len > 1u && r[len - 1u] == '/') len--;
  r[len] = '\0';
  if (len == 1u && r[0] == '/') return tl_strdup("/");
  const char* last_slash = wasm_strrchr_c(r, '/');
  return last_slash ? tl_strdup(last_slash + 1) : r;
}

char* Path_dirname(const char* p) {
  char* r = wasm_path_slashify(p);
  size_t len = strlen(r);
  if (len == 0u) return tl_strdup(".");
  while (len > 1u && r[len - 1u] == '/') len--;
  r[len] = '\0';
  if (len == 1u && r[0] == '/') return tl_strdup("/");
  const char* last_slash = wasm_strrchr_c(r, '/');
  if (!last_slash) return tl_strdup(".");
  size_t idx = (size_t)(last_slash - r);
  if (idx == 0u) return tl_strdup("/");
  return wasm_strdup_range(r, idx);
}

char* Path_extname(const char* p) {
  char* b = Path_basename(p);
  if (b[0] == '\0' || strcmp(b, "/") == 0 || strcmp(b, ".") == 0 || strcmp(b, "..") == 0) {
    return tl_strdup("");
  }
  const char* dot = wasm_strrchr_c(b, '.');
  if (!dot || dot == b) return tl_strdup("");
  return tl_strdup(dot);
}

char* Path_stem(const char* p) {
  char* b = Path_basename(p);
  if (b[0] == '\0' || strcmp(b, "/") == 0) return b;
  char* ext = Path_extname(b);
  size_t elen = strlen(ext);
  size_t blen = strlen(b);
  if (elen > 0u && elen < blen) return wasm_strdup_range(b, blen - elen);
  return b;
}

char* Path_withExt(const char* p, const char* ext) {
  char* r = wasm_path_slashify(p);
  if (r[0] == '\0') return tl_strdup("");
  char* d = Path_dirname(r);
  char* s = Path_stem(r);
  const char* re = ext ? ext : "";
  WasmSB full = { NULL, 0u, 0u };
  if (strcmp(d, "/") == 0) {
    wsb_ch(&full, '/');
  } else if (strcmp(d, ".") != 0) {
    wsb_str(&full, d);
    wsb_ch(&full, '/');
  }
  wsb_str(&full, s);
  if (re[0] != '\0') {
    if (re[0] != '.') wsb_ch(&full, '.');
    wsb_str(&full, re);
  }
  return full.buf ? full.buf : tl_strdup("");
}

void* Path_split(const char* p) {
  char* n = Path_normalize(p);
  if (strcmp(n, ".") == 0 || strcmp(n, "/") == 0) return array_alloc(0u);
  TLArray* out = array_alloc(0u);
  size_t len = strlen(n);
  size_t i = 0u;
  while (i < len) {
    while (i < len && n[i] == '/') i++;
    size_t st = i;
    while (i < len && n[i] != '/') i++;
    if (i > st) array_append_in_place(out, wasm_strdup_range(n + st, i - st));
  }
  return out;
}

static int wasm_b64_val(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
  if (c >= 'a' && c <= 'z') return (int)(c - 'a' + 26);
  if (c >= '0' && c <= '9') return (int)(c - '0' + 52);
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static char* wasm_b64_encode_bytes(const unsigned char* bytes, size_t len, bool url_safe) {
  static const char std_alpha[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  static const char url_alpha[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const char* alpha = url_safe ? url_alpha : std_alpha;
  WasmSB sb = { NULL, 0u, 0u };
  for (size_t i = 0u; i < len; i += 3u) {
    bool h1 = (i + 1u) < len;
    bool h2 = (i + 2u) < len;
    uint32_t b0 = (uint32_t)bytes[i];
    uint32_t b1 = h1 ? (uint32_t)bytes[i + 1u] : 0u;
    uint32_t b2 = h2 ? (uint32_t)bytes[i + 2u] : 0u;
    uint32_t t = (b0 << 16) | (b1 << 8) | b2;
    wsb_ch(&sb, alpha[(t >> 18) & 63u]);
    wsb_ch(&sb, alpha[(t >> 12) & 63u]);
    if (h1) wsb_ch(&sb, alpha[(t >> 6) & 63u]);
    else if (!url_safe) wsb_ch(&sb, '=');
    if (h2) wsb_ch(&sb, alpha[t & 63u]);
    else if (!url_safe) wsb_ch(&sb, '=');
  }
  return sb.buf ? sb.buf : tl_strdup("");
}

static char* wasm_b64_decode_impl(const char* input, bool url_safe, bool* out_ok) {
  if (!input) { if (out_ok) *out_ok = true; return tl_strdup(""); }
  WasmSB clean = { NULL, 0u, 0u };
  for (size_t i = 0u; input[i] != '\0'; i++) {
    unsigned char ch = (unsigned char)input[i];
    if (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n') continue;
    if (url_safe && ch == '-') ch = '+';
    else if (url_safe && ch == '_') ch = '/';
    wsb_ch(&clean, (char)ch);
  }
  if (clean.len == 0u) { if (out_ok) *out_ok = true; return tl_strdup(""); }
  if (url_safe) {
    size_t rem = clean.len % 4u;
    if (rem == 1u) { if (out_ok) *out_ok = false; return NULL; }
    if (rem == 2u) { wsb_ch(&clean, '='); wsb_ch(&clean, '='); }
    else if (rem == 3u) { wsb_ch(&clean, '='); }
  } else if (clean.len % 4u != 0u) {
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
      if (i < clen - pad) { if (out_ok) *out_ok = false; return NULL; }
    } else if (wasm_b64_val(ch) < 0) {
      if (out_ok) *out_ok = false;
      return NULL;
    }
  }
  size_t out_len = (clen / 4u) * 3u - pad;
  char* out = (char*)malloc(out_len + 1u);
  size_t oi = 0u;
  for (size_t i = 0u; i < clen; i += 4u) {
    int c0 = wasm_b64_val((unsigned char)clean.buf[i]);
    int c1 = wasm_b64_val((unsigned char)clean.buf[i + 1u]);
    int c2 = clean.buf[i + 2u] == '=' ? 0 : wasm_b64_val((unsigned char)clean.buf[i + 2u]);
    int c3 = clean.buf[i + 3u] == '=' ? 0 : wasm_b64_val((unsigned char)clean.buf[i + 3u]);
    uint32_t t = ((uint32_t)c0 << 18) | ((uint32_t)c1 << 12) | ((uint32_t)c2 << 6) | (uint32_t)c3;
    if (oi < out_len) out[oi++] = (char)((t >> 16) & 0xffu);
    if (oi < out_len) out[oi++] = (char)((t >> 8) & 0xffu);
    if (oi < out_len) out[oi++] = (char)(t & 0xffu);
  }
  out[out_len] = '\0';
  if (out_ok) *out_ok = true;
  return out;
}

char* Base64_encode(const char* input) {
  const unsigned char* bytes = (const unsigned char*)(input ? input : "");
  return wasm_b64_encode_bytes(bytes, strlen((const char*)bytes), false);
}

char* Base64_decode(const char* encoded) {
  bool ok = false;
  char* out = wasm_b64_decode_impl(encoded, false, &ok);
  if (!ok) _tl_panic("Base64.decode: invalid Base64 input", 1);
  return out ? out : tl_strdup("");
}

char* Base64_encodeUrl(const char* input) {
  const unsigned char* bytes = (const unsigned char*)(input ? input : "");
  return wasm_b64_encode_bytes(bytes, strlen((const char*)bytes), true);
}

char* Base64_decodeUrl(const char* encoded) {
  bool ok = false;
  char* out = wasm_b64_decode_impl(encoded, true, &ok);
  if (!ok) _tl_panic("Base64.decodeUrl: invalid Base64URL input", 1);
  return out ? out : tl_strdup("");
}

bool Base64_isValid(const char* input) {
  if (!input) return true;
  bool has_std = false, has_url = false;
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
  wasm_b64_decode_impl(input, !has_std, &ok);
  return ok;
}

static bool wasm_is_unreserved_byte(unsigned char b) {
  return (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') ||
         b == '-' || b == '_' || b == '.' || b == '~';
}

static int wasm_hex_digit(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

char* URL_encode(const char* input) {
  if (!input) return tl_strdup("");
  static const char hex[] = "0123456789ABCDEF";
  WasmSB sb = { NULL, 0u, 0u };
  for (const unsigned char* p = (const unsigned char*)input; *p; p++) {
    unsigned char c = *p;
    if (wasm_is_unreserved_byte(c)) {
      wsb_ch(&sb, (char)c);
    } else {
      wsb_ch(&sb, '%');
      wsb_ch(&sb, hex[(c >> 4) & 0x0f]);
      wsb_ch(&sb, hex[c & 0x0f]);
    }
  }
  return sb.buf ? sb.buf : tl_strdup("");
}

static char* wasm_url_decode_span(const char* s, size_t len, bool plus_as_space) {
  WasmSB sb = { NULL, 0u, 0u };
  for (size_t i = 0u; i < len; i++) {
    char c = s[i];
    if (plus_as_space && c == '+') {
      wsb_ch(&sb, ' ');
    } else if (c == '%' && i + 2u < len) {
      int h1 = wasm_hex_digit(s[i + 1u]);
      int h2 = wasm_hex_digit(s[i + 2u]);
      if (h1 >= 0 && h2 >= 0) {
        wsb_ch(&sb, (char)((h1 << 4) | h2));
        i += 2u;
      } else {
        wsb_ch(&sb, c);
      }
    } else {
      wsb_ch(&sb, c);
    }
  }
  return sb.buf ? sb.buf : tl_strdup("");
}

char* URL_decode(const char* encoded) {
  if (!encoded) return tl_strdup("");
  return wasm_url_decode_span(encoded, strlen(encoded), false);
}

static char* wasm_strdup_lower_range(const char* s, size_t n) {
  char* out = (char*)malloc(n + 1u);
  for (size_t i = 0u; i < n; i++) {
    char c = s[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    out[i] = c;
  }
  out[n] = '\0';
  return out;
}

static bool wasm_is_valid_scheme(const char* s, size_t n) {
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

static void wasm_url_parse_raw(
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
  *out_protocol = tl_strdup("");
  *out_host = tl_strdup("");
  *out_hostname = tl_strdup("");
  *out_port = tl_strdup("");
  *out_pathname = tl_strdup("");
  *out_search = tl_strdup("");
  *out_hash = tl_strdup("");
  *out_origin = tl_strdup("");
  if (!raw) return;

  size_t st = 0u;
  size_t en = strlen(raw);
  while (st < en && is_ascii_space(raw[st])) st++;
  while (en > st && is_ascii_space(raw[en - 1u])) en--;
  const char* s = raw + st;
  size_t slen = en - st;

  const char* sep = NULL;
  for (size_t i = 0u; i + 2u < slen; i++) {
    if (s[i] == ':' && s[i + 1u] == '/' && s[i + 2u] == '/') { sep = s + i; break; }
  }
  if (!sep || sep == s) return;
  size_t scheme_len = (size_t)(sep - s);
  if (!wasm_is_valid_scheme(s, scheme_len)) return;

  WasmSB psb = { NULL, 0u, 0u };
  wsb_str(&psb, wasm_strdup_lower_range(s, scheme_len));
  wsb_ch(&psb, ':');
  char* protocol = psb.buf ? psb.buf : tl_strdup("");

  s = sep + 3;
  slen -= scheme_len + 3u;

  size_t hash_pos = slen;
  for (size_t i = 0u; i < slen; i++) { if (s[i] == '#') { hash_pos = i; break; } }
  char* hash = hash_pos < slen ? wasm_strdup_range(s + hash_pos, slen - hash_pos) : tl_strdup("");
  slen = hash_pos;

  size_t query_pos = slen;
  for (size_t i = 0u; i < slen; i++) { if (s[i] == '?') { query_pos = i; break; } }
  char* search = query_pos < slen ? wasm_strdup_range(s + query_pos, slen - query_pos) : tl_strdup("");
  slen = query_pos;

  size_t slash_pos = slen;
  for (size_t i = 0u; i < slen; i++) { if (s[i] == '/') { slash_pos = i; break; } }
  char* pathname = slash_pos < slen ? wasm_strdup_range(s + slash_pos, slen - slash_pos) : tl_strdup("/");
  if (pathname[0] == '\0') pathname = tl_strdup("/");

  const char* auth = s;
  size_t auth_len = slash_pos;
  for (size_t i = auth_len; i > 0u; i--) {
    if (auth[i - 1u] == '@') { auth += i; auth_len -= i; break; }
  }

  char* hostname = NULL;
  char* port = tl_strdup("");
  if (auth_len > 0u && auth[0] == '[') {
    size_t close_idx = auth_len;
    for (size_t i = 1u; i < auth_len; i++) { if (auth[i] == ']') { close_idx = i; break; } }
    if (close_idx < auth_len) {
      hostname = wasm_strdup_lower_range(auth, close_idx + 1u);
      if (close_idx + 1u < auth_len && auth[close_idx + 1u] == ':') {
        port = wasm_strdup_range(auth + close_idx + 2u, auth_len - (close_idx + 2u));
      }
    } else {
      hostname = wasm_strdup_lower_range(auth, auth_len);
    }
  } else {
    size_t colon_idx = auth_len;
    for (size_t i = auth_len; i > 0u; i--) { if (auth[i - 1u] == ':') { colon_idx = i - 1u; break; } }
    if (colon_idx < auth_len) {
      hostname = wasm_strdup_lower_range(auth, colon_idx);
      port = wasm_strdup_range(auth + colon_idx + 1u, auth_len - colon_idx - 1u);
    } else {
      hostname = wasm_strdup_lower_range(auth, auth_len);
    }
  }

  if ((strcmp(protocol, "http:") == 0 && strcmp(port, "80") == 0) ||
      (strcmp(protocol, "https:") == 0 && strcmp(port, "443") == 0) ||
      (strcmp(protocol, "ws:") == 0 && strcmp(port, "80") == 0) ||
      (strcmp(protocol, "wss:") == 0 && strcmp(port, "443") == 0)) {
    port = tl_strdup("");
  }

  char* host = tl_strdup(hostname);
  if (port[0] != '\0') {
    WasmSB hsb = { NULL, 0u, 0u };
    wsb_str(&hsb, hostname);
    wsb_ch(&hsb, ':');
    wsb_str(&hsb, port);
    host = hsb.buf ? hsb.buf : hostname;
  }

  char* origin = tl_strdup("");
  if (host[0] != '\0') {
    WasmSB osb = { NULL, 0u, 0u };
    wsb_str(&osb, protocol);
    wsb_str(&osb, "//");
    wsb_str(&osb, host);
    origin = osb.buf ? osb.buf : tl_strdup("");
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
  wasm_url_parse_raw(raw, &protocol, &host, &hostname, &port, &pathname, &search, &hash, &origin);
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

static const char* wasm_rec_str_field(void* rec, const char* key) {
  void* v = _tl_record_get(rec, key);
  return v ? _tl_any_to_string(v) : "";
}

char* URL_format(void* parts) {
  const char* rp = parts ? wasm_rec_str_field(parts, "protocol") : "";
  const char* rh = parts ? wasm_rec_str_field(parts, "host") : "";
  const char* rhn = parts ? wasm_rec_str_field(parts, "hostname") : "";
  const char* rpt = parts ? wasm_rec_str_field(parts, "port") : "";
  const char* rpa = parts ? wasm_rec_str_field(parts, "pathname") : "";
  const char* rs = parts ? wasm_rec_str_field(parts, "search") : "";
  const char* rha = parts ? wasm_rec_str_field(parts, "hash") : "";

  WasmSB sb = { NULL, 0u, 0u };
  bool has_proto = rp[0] != '\0';
  bool has_auth = rh[0] != '\0' || rhn[0] != '\0' || rpt[0] != '\0';
  if (has_proto || has_auth) {
    if (has_proto) {
      size_t plen = strlen(rp);
      wsb_str(&sb, rp);
      if (rp[plen - 1u] != ':') wsb_ch(&sb, ':');
    }
    wsb_str(&sb, "//");
    if (rh[0] != '\0') wsb_str(&sb, rh);
    else {
      wsb_str(&sb, rhn);
      if (rpt[0] != '\0') { wsb_ch(&sb, ':'); wsb_str(&sb, rpt); }
    }
  }
  if (rpa[0] == '\0') wsb_ch(&sb, '/');
  else {
    if (rpa[0] != '/') wsb_ch(&sb, '/');
    wsb_str(&sb, rpa);
  }
  if (rs[0] != '\0') { if (rs[0] != '?') wsb_ch(&sb, '?'); wsb_str(&sb, rs); }
  if (rha[0] != '\0') { if (rha[0] != '#') wsb_ch(&sb, '#'); wsb_str(&sb, rha); }
  return sb.buf ? sb.buf : tl_strdup("/");
}

static void wasm_query_slice(const char* input, const char** out_start, size_t* out_len) {
  if (!input) { *out_start = ""; *out_len = 0u; return; }
  const char* q = wasm_strchr_c(input, '?');
  const char* s = q ? (q + 1) : input;
  const char* h = wasm_strchr_c(s, '#');
  size_t len = h ? (size_t)(h - s) : strlen(s);
  if (len > 0u && s[0] == '?') { s++; len--; }
  *out_start = s;
  *out_len = len;
}

void* URL_parseQuery(const char* input) {
  void* m = Map_new();
  const char* s = NULL;
  size_t len = 0u;
  wasm_query_slice(input, &s, &len);
  size_t i = 0u;
  while (i < len) {
    size_t st = i;
    while (i < len && s[i] != '&') i++;
    size_t plen = i - st;
    if (plen > 0u) {
      size_t eq = plen;
      for (size_t j = 0u; j < plen; j++) { if (s[st + j] == '=') { eq = j; break; } }
      if (eq < plen) {
        char* k = wasm_url_decode_span(s + st, eq, true);
        char* v = wasm_url_decode_span(s + st + eq + 1u, plen - eq - 1u, true);
        Map_set(m, k, v);
      } else {
        Map_set(m, wasm_url_decode_span(s + st, plen, true), tl_strdup(""));
      }
    }
    i++;
  }
  return m;
}

char* URL_buildQuery(void* params) {
  if (!params) return tl_strdup("");
  WasmSB sb = { NULL, 0u, 0u };
  bool first = true;
  if (obj_kind_of(params) == TL_OBJ_MAP) {
    TLMap* m = (TLMap*)params;
    for (size_t i = 0u; i < m->entry_len; i++) {
      if (!m->entries[i].alive) continue;
      if (!first) wsb_ch(&sb, '&');
      first = false;
      wsb_str(&sb, URL_encode(m->entries[i].key));
      wsb_ch(&sb, '=');
      wsb_str(&sb, URL_encode(m->entries[i].val ? _tl_any_to_string(m->entries[i].val) : ""));
    }
  } else if (obj_kind_of(params) == TL_OBJ_RECORD) {
    TLRecord* r = (TLRecord*)params;
    for (size_t i = 0u; i < r->len; i++) {
      if (!first) wsb_ch(&sb, '&');
      first = false;
      wsb_str(&sb, URL_encode(r->entries[i].key ? r->entries[i].key : ""));
      wsb_ch(&sb, '=');
      wsb_str(&sb, URL_encode(r->entries[i].val ? _tl_any_to_string(r->entries[i].val) : ""));
    }
  }
  return sb.buf ? sb.buf : tl_strdup("");
}

char* URL_getParam(const char* url_or_query, const char* key) {
  const char* target = key ? key : "";
  const char* s = NULL;
  size_t len = 0u;
  wasm_query_slice(url_or_query, &s, &len);
  char* found = tl_strdup("");
  size_t i = 0u;
  while (i < len) {
    size_t st = i;
    while (i < len && s[i] != '&') i++;
    size_t plen = i - st;
    if (plen > 0u) {
      size_t eq = plen;
      for (size_t j = 0u; j < plen; j++) { if (s[st + j] == '=') { eq = j; break; } }
      char* k = wasm_url_decode_span(s + st, eq < plen ? eq : plen, true);
      if (strcmp(k, target) == 0) {
        found = eq < plen ? wasm_url_decode_span(s + st + eq + 1u, plen - eq - 1u, true) : tl_strdup("");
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
  wasm_query_slice(url_or_query, &s, &len);
  size_t i = 0u;
  while (i < len) {
    size_t st = i;
    while (i < len && s[i] != '&') i++;
    size_t plen = i - st;
    if (plen > 0u) {
      size_t eq = plen;
      for (size_t j = 0u; j < plen; j++) { if (s[st + j] == '=') { eq = j; break; } }
      char* k = wasm_url_decode_span(s + st, eq < plen ? eq : plen, true);
      if (strcmp(k, target) == 0) return true;
    }
    i++;
  }
  return false;
}

bool URL_isValid(const char* raw) {
  char *protocol, *host, *hostname, *port, *pathname, *search, *hash, *origin;
  wasm_url_parse_raw(raw, &protocol, &host, &hostname, &port, &pathname, &search, &hash, &origin);
  return protocol[0] != '\0' && hostname[0] != '\0';
}

static int64_t wasm_floor_div_i64(int64_t a, int64_t b) {
  int64_t q = a / b;
  int64_t r = a % b;
  if (r != 0 && ((r < 0) != (b < 0))) q--;
  return q;
}

static int64_t wasm_floor_mod_i64(int64_t a, int64_t b) {
  return a - wasm_floor_div_i64(a, b) * b;
}

static int64_t wasm_days_from_civil(int64_t y, int64_t m, int64_t d) {
  int64_t m0 = m - 1;
  y += wasm_floor_div_i64(m0, 12);
  int64_t nm = wasm_floor_mod_i64(m0, 12) + 1;
  int64_t cy = y - (nm <= 2 ? 1 : 0);
  int64_t era = (cy >= 0 ? cy : cy - 399) / 400;
  int64_t yoe = cy - era * 400;
  int64_t doy = (153 * (nm + (nm > 2 ? -3 : 9)) + 2) / 5;
  int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097 + doe - 719468 + (d - 1);
}

static void wasm_civil_from_days(int64_t z, int64_t* yr, int* mo, int* da) {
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

static void wasm_unpack_utc_ms(double raw_ms, int64_t* yr, int* mo, int* da, int* ho, int* mi, int* se, int* ms_part, int* wday) {
  int64_t total_ms = (raw_ms == raw_ms) ? (int64_t)raw_ms : 0;
  int64_t days = wasm_floor_div_i64(total_ms, 86400000);
  int64_t rem_ms = wasm_floor_mod_i64(total_ms, 86400000);
  wasm_civil_from_days(days, yr, mo, da);
  int64_t tot_sec = rem_ms / 1000;
  *ms_part = (int)(rem_ms % 1000);
  *ho = (int)(tot_sec / 3600);
  *mi = (int)((tot_sec % 3600) / 60);
  *se = (int)(tot_sec % 60);
  *wday = (int)wasm_floor_mod_i64(days + 4, 7);
}

static void wasm_push_pad_u64(WasmSB* sb, int64_t v, int width) {
  char tmp[32];
  if (v < 0) v = -v;
  int idx = 0;
  do {
    tmp[idx++] = (char)('0' + (v % 10));
    v /= 10;
  } while (v > 0 && idx < 31);
  while (idx < width) tmp[idx++] = '0';
  while (idx > 0) wsb_ch(sb, tmp[--idx]);
}

double Time_now(void) { return _tl_host_time_now(); }
double Time_nowSeconds(void) { return (double)((int64_t)(_tl_host_time_now() / 1000.0)); }

double Time_fromParts(double year, double month, double day, double hours, double minutes, double seconds) {
  int64_t days = wasm_days_from_civil((int64_t)year, (int64_t)month, (int64_t)day);
  int64_t total_ms = ((days * 24 + (int64_t)hours) * 60 + (int64_t)minutes) * 60000 + (int64_t)seconds * 1000;
  return (double)total_ms;
}

double Time_year(double ms) { int64_t y; int mo, da, ho, mi, se, f, wd; wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd); return (double)y; }
double Time_month(double ms) { int64_t y; int mo, da, ho, mi, se, f, wd; wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd); return (double)mo; }
double Time_day(double ms) { int64_t y; int mo, da, ho, mi, se, f, wd; wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd); return (double)da; }
double Time_hours(double ms) { int64_t y; int mo, da, ho, mi, se, f, wd; wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd); return (double)ho; }
double Time_minutes(double ms) { int64_t y; int mo, da, ho, mi, se, f, wd; wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd); return (double)mi; }
double Time_seconds(double ms) { int64_t y; int mo, da, ho, mi, se, f, wd; wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd); return (double)se; }
double Time_weekday(double ms) { int64_t y; int mo, da, ho, mi, se, f, wd; wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd); return (double)wd; }

char* Time_formatIso(double ms) {
  if (ms != ms) return tl_strdup("1970-01-01T00:00:00.000Z");
  int64_t y; int mo, da, ho, mi, se, f, wd;
  wasm_unpack_utc_ms(ms, &y, &mo, &da, &ho, &mi, &se, &f, &wd);
  WasmSB sb = { NULL, 0u, 0u };
  if (y < 0) { wsb_ch(&sb, '-'); wasm_push_pad_u64(&sb, -y, 4); }
  else { wasm_push_pad_u64(&sb, y, 4); }
  wsb_ch(&sb, '-'); wasm_push_pad_u64(&sb, mo, 2);
  wsb_ch(&sb, '-'); wasm_push_pad_u64(&sb, da, 2);
  wsb_ch(&sb, 'T'); wasm_push_pad_u64(&sb, ho, 2);
  wsb_ch(&sb, ':'); wasm_push_pad_u64(&sb, mi, 2);
  wsb_ch(&sb, ':'); wasm_push_pad_u64(&sb, se, 2);
  wsb_ch(&sb, '.'); wasm_push_pad_u64(&sb, f, 3);
  wsb_ch(&sb, 'Z');
  return sb.buf ? sb.buf : tl_strdup("1970-01-01T00:00:00.000Z");
}

static bool wasm_parse_digits_n(const char* p, size_t n, int64_t* out) {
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
  size_t st = 0u, en = strlen(iso);
  while (st < en && is_ascii_space(iso[st])) st++;
  while (en > st && is_ascii_space(iso[en - 1u])) en--;
  const char* s = iso + st;
  size_t len = en - st;
  size_t pos = 0u;
  int ysign = 1;
  if (pos < len && s[pos] == '-') { ysign = -1; pos++; }
  int64_t yr = 0, mo = 0, da = 0, ho = 0, mi = 0, se = 0, frac = 0;
  if (pos + 10u > len) return 0.0;
  if (!wasm_parse_digits_n(s + pos, 4u, &yr)) return 0.0;
  pos += 4u;
  if (s[pos++] != '-') return 0.0;
  if (!wasm_parse_digits_n(s + pos, 2u, &mo)) return 0.0;
  pos += 2u;
  if (s[pos++] != '-') return 0.0;
  if (!wasm_parse_digits_n(s + pos, 2u, &da)) return 0.0;
  pos += 2u;
  int64_t tz_off_min = 0;
  if (pos < len) {
    if (s[pos] != 'T' && s[pos] != 't' && s[pos] != ' ') return 0.0;
    pos++;
    if (pos + 5u > len) return 0.0;
    if (!wasm_parse_digits_n(s + pos, 2u, &ho)) return 0.0;
    pos += 2u;
    if (s[pos++] != ':') return 0.0;
    if (!wasm_parse_digits_n(s + pos, 2u, &mi)) return 0.0;
    pos += 2u;
    if (pos < len && s[pos] == ':') {
      pos++;
      if (pos + 2u > len || !wasm_parse_digits_n(s + pos, 2u, &se)) return 0.0;
      pos += 2u;
      if (pos < len && s[pos] == '.') {
        pos++;
        size_t fstart = pos;
        int64_t mult = 100;
        while (pos < len && s[pos] >= '0' && s[pos] <= '9') {
          if (mult > 0) { frac += (s[pos] - '0') * mult; mult /= 10; }
          pos++;
        }
        if (pos == fstart) return 0.0;
      }
    }
    if (pos < len) {
      if (s[pos] == 'Z' || s[pos] == 'z') pos++;
      else if (s[pos] == '+' || s[pos] == '-') {
        int sign = (s[pos] == '+') ? 1 : -1;
        pos++;
        int64_t oh = 0, om = 0;
        if (pos + 2u > len || !wasm_parse_digits_n(s + pos, 2u, &oh)) return 0.0;
        pos += 2u;
        if (pos < len && s[pos] == ':') pos++;
        if (pos + 2u > len || !wasm_parse_digits_n(s + pos, 2u, &om)) return 0.0;
        pos += 2u;
        tz_off_min = sign * (oh * 60 + om);
      } else return 0.0;
    }
  }
  if (pos != len) return 0.0;
  yr *= ysign;
  int64_t days = wasm_days_from_civil(yr, mo, da);
  int64_t utc_ms = ((days * 24 + ho) * 60 + mi) * 60000 + se * 1000 + frac;
  utc_ms -= tz_off_min * 60000;
  return (double)utc_ms;
}

double Time_addSeconds(double ms, double sec) { return ms + sec * 1000.0; }
double Time_addMinutes(double ms, double min) { return ms + min * 60000.0; }
double Time_addHours(double ms, double hrs) { return ms + hrs * 3600000.0; }
double Time_addDays(double ms, double days) { return ms + days * 86400000.0; }
double Time_diffMs(double a, double b) { return a - b; }
void Time_sleep(double ms) { _tl_host_sleep(ms); }

/* ============================================================================
 * Freestanding Headless Raylib & ImGui Stubs
 * ============================================================================ */

static double g_wasm_rl_w = 800.0;
static double g_wasm_rl_h = 450.0;

char* Raylib_color(double r, double g, double b, double a) {
  (void)a;
  char* s = concat("rgb(", concat(to_string((double)(int32_t)r), concat(", ", concat(to_string((double)(int32_t)g), concat(", ", concat(to_string((double)(int32_t)b), ")"))))));
  return s;
}
char* Raylib_rgb(double r, double g, double b) { return Raylib_color(r, g, b, 255.0); }
char* Raylib_hexColor(const char* hex) { return tl_strdup(hex ? hex : "#ffffff"); }
char* Raylib_fade(const char* color, double alpha) { (void)alpha; return tl_strdup(color ? color : "#ffffff"); }
void Raylib_initWindow(double w, double h, const char* t) {
  g_wasm_rl_w = w;
  g_wasm_rl_h = h;
  char* msg = concat("[Raylib] initWindow(", concat(to_string((double)(int32_t)w), concat(", ", concat(to_string((double)(int32_t)h), concat(", \"", concat(t ? t : "", "\")"))))));
  _tl_println_str(msg);
}
void Raylib_closeWindow(void) {}
bool Raylib_isWindowReady(void) { return true; }
bool Raylib_windowShouldClose(void) { return true; }
void Raylib_setTargetFPS(double fps) { (void)fps; }
double Raylib_getScreenWidth(void) { return g_wasm_rl_w; }
double Raylib_getScreenHeight(void) { return g_wasm_rl_h; }
double Raylib_getFrameTime(void) { return 1.0 / 60.0; }
double Raylib_getFPS(void) { return 60.0; }
double Raylib_getTime(void) { return 0.0; }
void* Raylib_getCanvas(void) { return NULL; }
void* Raylib_getContext(void) { return NULL; }
void Raylib_beginDrawing(void) {}
void Raylib_endDrawing(void) {}
void Raylib_clearBackground(const char* c) { (void)c; }
void Raylib_runLoop(void* cb) { if (cb) _tl_call_closure_argv(cb, 0, NULL); }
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
char* Raylib_getCharPressed(void) { return tl_strdup(""); }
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

void ImGui_init(double w, double h, const char* t) {
  g_wasm_rl_w = w;
  g_wasm_rl_h = h;
  char* msg = concat("[ImGui] init(", concat(to_string((double)(int32_t)w), concat(", ", concat(to_string((double)(int32_t)h), concat(", \"", concat(t ? t : "", "\")"))))));
  _tl_println_str(msg);
}
void ImGui_newFrame(void) {}
bool ImGui_begin(const char* t, double x, double y, double w, double h) { (void)t;(void)x;(void)y;(void)w;(void)h; return true; }
void ImGui_end(void) {}
void ImGui_render(void) {}
void ImGui_runLoop(void* cb) { if (cb) _tl_call_closure_argv(cb, 0, NULL); }
void ImGui_setTheme(const char* n) { (void)n; }
char* ImGui_getTheme(void) { return tl_strdup("indigo"); }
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
char* ImGui_inputText(const char* l, const char* t) { (void)l; return tl_strdup(t ? t : ""); }
double ImGui_combo(const char* l, double idx, void* it) { (void)l;(void)it; return idx; }
char* ImGui_colorEdit(const char* l, const char* c) { (void)l; return tl_strdup(c ? c : "#6366f1"); }
bool ImGui_collapsingHeader(const char* l, bool d) { (void)l; return d; }
double ImGui_tabBar(const char* id, void* tabs, double idx) { (void)id;(void)tabs; return idx; }
void ImGui_plotLines(const char* l, void* v, double mn, double mx, double h) { (void)l;(void)v;(void)mn;(void)mx;(void)h; }
void ImGui_plotHistogram(const char* l, void* v, double mn, double mx, double h) { (void)l;(void)v;(void)mn;(void)mx;(void)h; }



