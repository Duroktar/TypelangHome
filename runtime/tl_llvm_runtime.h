#ifndef TL_LLVM_RUNTIME_H
#define TL_LLVM_RUNTIME_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ============================================================================
 * TypeLang Native LLVM IR C Runtime Library
 * Implements every @_tl_* and stdlib helper emitted by CoreLLVMCodeGen.
 * Pure C11, zero dependencies beyond libc + libm.
 * ============================================================================ */

/* Frame arena allocator for zero-leak 60 FPS game/simulation loops */
void tl_frame_begin(void);
void tl_frame_end(void);
void* tl_frame_alloc(size_t size);
size_t tl_frame_bytes_used(void);

/* Boxing / unboxing & dynamic equality/formatting */
void* _tl_box_double(double v);
void* _tl_box_bool(bool b);
double _tl_unbox_double(void* p);
bool _tl_unbox_bool(void* p);
bool _tl_eq_any(void* a, void* b);
char* _tl_bool_to_string(bool b);
char* _tl_any_to_string(void* p);

/* Records / arrays */
void* _tl_record_new(void);
void* _tl_record_new_static(int32_t count, ...);
void _tl_record_set(void* rec, const char* key, void* val);
void _tl_record_set_slot(void* rec, int32_t slot, const char* key, void* val);
void _tl_record_copy(void* dst, void* src);
void* _tl_record_get(void* rec, const char* key);
void* _tl_record_get_slot(void* rec, int32_t slot, const char* key);
void _tl_array_register(void* arr);
void* _tl_array_push(void* arr, void* val);
void* _tl_num_array_empty(void);
void* _tl_num_array_new(int32_t count, ...);
void* _tl_num_array_from(void* arr);
void _tl_num_array_register(void* arr);
void* _tl_num_array_push(void* arr, double val);
double _tl_num_array_get(void* arr, double idx);
void _tl_num_array_set(void* arr, double idx, double val);

/* Closure environments & mutable cells */
void* _tl_env_alloc(int32_t count);
void _tl_env_set(void* env, int32_t idx, void* val);
void* _tl_env_get(void* env, int32_t idx);
void* _tl_cell_new(void* val);
void* _tl_cell_get(void* cell);
void _tl_cell_set(void* cell, void* val);

/* Closures, function refs, methods & dynamic calls */
void* _tl_make_closure(void* fn_ptr, void* env);
void* _tl_make_fn_ref(void* fn_ptr);
void* _tl_mark_method(void* clos);
void* _tl_call_closure_d(void* clos, ...);
void* _tl_call_closure_b(void* clos, ...);
void* _tl_call_closure_p(void* clos, ...);
void* _tl_call_closure_argv(void* clos, int32_t argc, void** argv);
void* _tl_call_member(void* obj, const char* name, int32_t argc, ...);
void* _tl_call_member_argv(void* obj, const char* name, int32_t argc, void** argv);

/* Ranges & collection helpers */
void* _tl_range(double start, double end, bool inclusive);
void* map(void* collection, void* fn);
void* filter(void* collection, void* fn);
void* flatMap(void* collection, void* fn);
void* Array_map(void* arr, void* fn);
void* Array_filter(void* arr, void* fn);
void* Array_reduce(void* arr, void* fn, void* init);
void* Array_push(void* arr, void* val);
void* Array_pop(void* arr);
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

/* String stdlib helpers */
char* String_concat(const char* a, const char* b);
char* String_trim(const char* s);
char* String_toUpperCase(const char* s);
char* String_toLowerCase(const char* s);
void* String_split(const char* s, const char* delim);
char* String_slice(const char* s, double start, double end);
char* String_substring(const char* s, double start, double end);
bool String_contains(const char* s, const char* needle);
bool String_startsWith(const char* s, const char* prefix);
bool String_endsWith(const char* s, const char* suffix);
double String_indexOf(const char* s, const char* needle);
char* String_replace(const char* s, const char* search, const char* replacement);
double String_charCodeAt(const char* s, double idx);
char* String_fromCharCode(double code);
char* String_repeat(const char* s, double count);
char* String_padStart(const char* s, double target_len, const char* pad);
char* String_padEnd(const char* s, double target_len, const char* pad);
double String_lastIndexOf(const char* s, const char* needle);
char* String_replaceAll(const char* s, const char* search, const char* replacement);
bool String_isEmpty(const char* s);

/* Map / Set / JSON stdlib helpers */
void* Map_new(void);
void* Map_set(void* map, const char* key, void* val);
void* Map_get(void* map, const char* key);
bool Map_has(void* map, const char* key);
bool Map_delete(void* map, const char* key);
void* Map_keys(void* map);
void* Map_values(void* map);
void* Map_entries(void* map);
double Map_size(void* map);
void Map_clear(void* map);

void* Set_new(void);
void* Set_add(void* set, void* val);
bool Set_has(void* set, void* val);
bool Set_delete(void* set, void* val);
void* Set_values(void* set);
double Set_size(void* set);
void Set_clear(void* set);

void* JSON_parse(const char* src);
char* JSON_stringify(void* val);

/* Self-hosting OS / FS / IO / diagnostics helpers */
void tl_set_args(int argc, char** argv);
void* OS_args(void);
double OS_argCount(void);
char* OS_env(const char* name);
void OS_exit(double code);
void OS_sleep(double ms);
char* FS_readFile(const char* path);
void FS_writeFile(const char* path, const char* content);
bool FS_exists(const char* path);
void* FS_readDir(const char* path);
bool FS_mkdir(const char* path);
bool FS_remove(const char* path);
void IO_eprintln(const char* msg);
char* IO_readLine(void);
char* IO_prompt(const char* msg);
char* IO_readAll(void);
void _tl_panic(const char* msg, int32_t code);
void _tl_print_str(const char* s);
void _tl_println_str(const char* s);
void _tl_print_num(double n);
void _tl_println_num(double n);
void _tl_print_bool(bool b);
void _tl_println_bool(bool b);

/* Network I/O & HTTP/1.1 stdlib helpers */
double Net_connect(const char* host, double port);
double Net_listen(double port);
double Net_accept(double server_sock);
double Net_send(double sock, const char* data);
char* Net_recv(double sock, double max_bytes);
char* Net_recvAll(double sock, double max_bytes);
void Net_close(double sock);
double Net_localPort(double sock);
bool Net_setTimeout(double sock, double ms);
char* Net_resolve(const char* host);
char* Net_lastError(void);
void* Net_parseUrl(const char* url);

void* HTTP_get(const char* url);
void* HTTP_post(const char* url, const char* body);
void* HTTP_request(const char* method, const char* url, void* headers, const char* body);
void* HTTP_readRequest(double sock);
bool HTTP_writeResponse(double sock, double status, const char* body, const char* content_type);
char* HTTP_urlEncode(const char* s);
char* HTTP_urlDecode(const char* s);

/* Core stdlib helpers */
char* to_string(double v);
char* concat(const char* a, const char* b);
double len(void* p);
double parse_int(const char* s);
double parse_float(const char* s);
double time_now(void);

double Math_min(double a, double b);
double Math_max(double a, double b);
double Math_atan2(double a, double b);
double Math_log(double a);
double Math_random(void);
double Math_sqrt(double a);
double Math_pow(double a, double b);
double Math_abs(double a);
double Math_floor(double a);
double Math_ceil(double a);
double Math_sin(double a);
double Math_cos(double a);
double Math_tan(double a);
double Math_asin(double a);
double Math_acos(double a);
double Math_atan(double a);
double Math_hypot(double a, double b);
double Math_clamp(double x, double lo, double hi);
double Math_lerp(double a, double b, double t);
double Math_sign(double a);
double Math_trunc(double a);
double Math_fract(double a);
double Math_degToRad(double a);
double Math_radToDeg(double a);
double Math_round(double a);
double Math_bitwise_and(double a, double b);
double Math_bitwise_or(double a, double b);
double Math_bitwise_xor(double a, double b);
double Math_bitwise_not(double a);
double Math_bitwise_shl(double a, double b);
double Math_bitwise_shr(double a, double b);

/* Core-to-C11 backend helpers (ADT, arrays, indexing, print, dynamic ops) */
void* _tl_adt_new(int32_t tag, int32_t arity, ...);
void* _tl_adt_new_named(int32_t tag, const char* ctor_name, int32_t arity, ...);
int32_t _tl_adt_tag(void* p);
void* _tl_adt_field(void* p, int32_t idx);
void* _tl_array_new(int32_t count, ...);
void* _tl_index_get(void* target, void* idx);
void _tl_index_set(void* target, void* idx, void* val);
void* _tl_print(void* p);
void* _tl_println(void* p);
void* _tl_to_string_any(void* p);
void* _tl_add_any(void* a, void* b);
void* _tl_sub_any(void* a, void* b);
void* _tl_mul_any(void* a, void* b);
void* _tl_div_any(void* a, void* b);
void* _tl_mod_any(void* a, void* b);
void* _tl_pow_any(void* a, void* b);
void* _tl_neg_any(void* a);
void* _tl_lt_any(void* a, void* b);
void* _tl_le_any(void* a, void* b);
void* _tl_gt_any(void* a, void* b);
void* _tl_ge_any(void* a, void* b);
void* _tl_eq_box(void* a, void* b);
void* _tl_neq_box(void* a, void* b);

/* Monadic stdlib helpers (Option, Result, Either, Reader, Writer, State, Task/IO) */
void* Option_Some(void* val);
void* Option_pure(void* val);
void* Option_None(void);
void* Option_isSome(void* opt);
void* Option_isNone(void* opt);
void* Option_getOrElse(void* opt, void* fallback);
void* Option_map(void* opt, void* fn);
void* Option_flatMap(void* opt, void* fn);
void* Option_filter(void* opt, void* pred);
void* Option_flatten(void* opt);
void* Option_orElse(void* opt, void* fallback);
void* Option_fromNullable(void* val);
void* Option_fold(void* opt, void* fallback, void* fn);
void* Option_toResult(void* opt, void* err);

void* Result_Ok(void* val);
void* Result_pure(void* val);
void* Result_Err(void* err);
void* Result_isOk(void* res);
void* Result_isErr(void* res);
void* Result_getOrElse(void* res, void* fallback);
void* Result_map(void* res, void* fn);
void* Result_mapError(void* res, void* fn);
void* Result_flatMap(void* res, void* fn);
void* Result_orElse(void* res, void* fallback);
void* Result_fold(void* res, void* on_err, void* on_ok);
void* Result_toOption(void* res);

void* Either_Left(void* val);
void* Either_Right(void* val);
void* Either_pure(void* val);
void* Either_isLeft(void* e);
void* Either_isRight(void* e);
void* Either_getOrElse(void* e, void* fallback);
void* Either_map(void* e, void* fn);
void* Either_mapLeft(void* e, void* fn);
void* Either_flatMap(void* e, void* fn);
void* Either_swap(void* e);
void* Either_fold(void* e, void* on_left, void* on_right);

void* Reader_pure(void* val);
void* Reader_ask(void);
void* Reader_asks(void* fn);
void* Reader_run(void* rd, void* env_val);
void* Reader_map(void* rd, void* fn);
void* Reader_flatMap(void* rd, void* fn);

void* Writer_pure(void* val);
void* Writer_tell(void* msg);
void* Writer_run(void* w);
void* Writer_value(void* w);
void* Writer_log(void* w);
void* Writer_map(void* w, void* fn);
void* Writer_flatMap(void* w, void* fn);

void* State_pure(void* val);
void* State_get(void);
void* State_set(void* s);
void* State_modify(void* fn);
void* State_run(void* st, void* s);
void* State_evalState(void* st, void* s);
void* State_execState(void* st, void* s);
void* State_map(void* st, void* fn);
void* State_flatMap(void* st, void* fn);

void* Task_pure(void* val);
void* Task_succeed(void* val);
void* Task_delay(void* fn);
void* Task_run(void* t);
void* Task_map(void* t, void* fn);
void* Task_flatMap(void* t, void* fn);

/* Algebraic stdlib helpers */
void* Setoid_equals(void* a, void* b);
void* Setoid_notEquals(void* a, void* b);
void* Ord_compare(void* a, void* b);
void* Ord_min(void* a, void* b);
void* Ord_max(void* a, void* b);
void* Ord_clamp(void* val, void* lo, void* hi);
void* Ord_between(void* val, void* lo, void* hi);
void* Ord_isLess(void* a, void* b);
void* Ord_isGreater(void* a, void* b);
void* Ord_isEqual(void* a, void* b);
void* Semigroup_combine(void* a, void* b);
void* SemiGroup_combine(void* a, void* b);
void* Semigroup_concatAll(void* arr, void* fallback);
void* Monoid_concatAll(void* arr, void* empty_val);
void* Monoid_empty(void* kind);
void* Monoid_All_combine(void* a, void* b);
void* Monoid_Any_combine(void* a, void* b);
void* Monoid_Sum_combine(void* a, void* b);
void* Monoid_Product_combine(void* a, void* b);
void* Monoid_String_combine(void* a, void* b);
void* Monoid_Array_combine(void* a, void* b);
void* Group_invert(void* a);
void* Group_subtract(void* a, void* b);
void* Functor_map(void* fa, void* fn);
void* Contravariant_contramap(void* fa, void* fn);
void* Applicative_ap(void* ff, void* fa);
void* Applicative_lift2(void* fn, void* fa, void* fb);
void* Validation_Valid(void* val);
void* Validation_Invalid(void* err);
void* Validation_isValid(void* v);
void* Validation_isInvalid(void* v);
void* Validation_accumulate(void* v1, void* v2, void* fn);
void* Validation_getOrElse(void* v, void* fallback);
void* Bifunctor_bimap(void* fab, void* f, void* g);
void* Foldable_foldLeft(void* fa, void* init, void* fn);

/* Async / Thread / Channel / Sync stdlib helpers */
void* Async_spawn(void* fn);
void* Async_resolve(void* val);
void* Async_await(void* fut);
void* Async_blockOn(void* fut);
void* Async_all(void* futures);
void* Async_race(void* futures);
void* Async_sleep(double ms);
void* Async_yieldNow(void);

void* Thread_spawn(void* fn);
void* Thread_join(void* handle);
double Thread_cpuCount(void);
double Thread_currentId(void);
void Thread_yieldNow(void);

void* Channel_unbounded(void);
void* Channel_bounded(double cap);
bool Channel_send(void* ch, void* val);
void* Channel_recv(void* ch);
void* Channel_tryRecv(void* ch);
void Channel_close(void* ch);
bool Channel_isClosed(void* ch);
double Channel_len(void* ch);

void* Sync_newMutex(void* initial);
void* Sync_withLock(void* mutex, void* fn);
void* Sync_get(void* mutex);
void Sync_set(void* mutex, void* val);
void* Sync_update(void* mutex, void* fn);
void* Sync_newAtomic(double initial);
double Sync_load(void* atomic);
void Sync_store(void* atomic, double val);
double Sync_add(void* atomic, double delta);
bool Sync_compareAndSwap(void* atomic, double expected, double desired);

/* Concurrent HTTP server & non-blocking client helpers */
void* HTTP_response(double status, const char* body, const char* content_type);
void* HTTP_text(double status, const char* body);
void* HTTP_json(double status, const char* body);
void* HTTP_fetch(const char* url);
void* HTTP_fetchWith(const char* method, const char* url, void* headers, const char* body);
void HTTP_serve(double port, void* handler);
void* HTTP_serveAsync(double port, void* handler);
void HTTP_stopServer(void* server);
double HTTP_serverPort(void* server);

/* Pluggable C-ABI Runtime VTable */
#define TL_RUNTIME_ABI_VERSION 1u

typedef struct TLRuntimeVTable {
  uint32_t version;
  const char* name;
  /* Async scheduler & futures */
  void* (*async_spawn)(void* fn);
  void* (*async_resolve)(void* val);
  void* (*async_await)(void* fut);
  void* (*async_block_on)(void* fut);
  void* (*async_all)(void* futures);
  void* (*async_race)(void* futures);
  void* (*async_sleep)(double ms);
  void* (*async_yield_now)(void);
  /* OS / worker threads */
  void* (*thread_spawn)(void* fn);
  void* (*thread_join)(void* handle);
  double (*thread_cpu_count)(void);
  double (*thread_current_id)(void);
  void (*thread_yield_now)(void);
  /* Channels */
  void* (*channel_unbounded)(void);
  void* (*channel_bounded)(double cap);
  bool (*channel_send)(void* ch, void* val);
  void* (*channel_recv)(void* ch);
  void* (*channel_try_recv)(void* ch);
  void (*channel_close)(void* ch);
  bool (*channel_is_closed)(void* ch);
  double (*channel_len)(void* ch);
  /* Synchronization */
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
  /* Concurrent HTTP server & client */
  void* (*http_fetch)(const char* method, const char* url, void* headers, const char* body);
  void* (*http_serve_start)(double port, void* handler);
  void (*http_serve)(double port, void* handler);
  void (*http_stop_server)(void* server);
  double (*http_server_port)(void* server);
} TLRuntimeVTable;

void tl_runtime_register(const TLRuntimeVTable* vtable);
const TLRuntimeVTable* tl_runtime_get(void);
const TLRuntimeVTable* tl_runtime_default_pthreads(void);
const TLRuntimeVTable* tl_runtime_default_cooperative(void);
void* tl_runtime_promote_shared(void* val);

/* Node HTTP server simulation helpers */
void* Node_createApp(void);
void* Node_get(void* app, void* path, void* handler);
void* Node_post(void* app, void* path, void* handler);
void* Node_use(void* app, void* mw);
void* Node_listen(void* app, void* port, void* cb);
void* Node_send(void* res, void* body);
void* Node_json(void* res, void* data);
void* Node_status(void* res, void* code);
void* Node_now(void);

/* Path, Base64, URL, and Time stdlib helpers */
char* Path_join(const char* a, const char* b);
char* Path_joinAll(void* parts);
char* Path_normalize(const char* p);
char* Path_dirname(const char* p);
char* Path_basename(const char* p);
char* Path_extname(const char* p);
char* Path_stem(const char* p);
char* Path_withExt(const char* p, const char* ext);
bool Path_isAbsolute(const char* p);
void* Path_split(const char* p);

char* Base64_encode(const char* input);
char* Base64_decode(const char* encoded);
char* Base64_encodeUrl(const char* input);
char* Base64_decodeUrl(const char* encoded);
bool Base64_isValid(const char* input);

void* URL_parse(const char* raw);
char* URL_format(void* parts);
char* URL_encode(const char* input);
char* URL_decode(const char* encoded);
void* URL_parseQuery(const char* input);
char* URL_buildQuery(void* params);
char* URL_getParam(const char* url_or_query, const char* key);
bool URL_hasParam(const char* url_or_query, const char* key);
bool URL_isValid(const char* raw);

double Time_now(void);
double Time_nowSeconds(void);
double Time_fromParts(double year, double month, double day, double hours, double minutes, double seconds);
double Time_year(double ms);
double Time_month(double ms);
double Time_day(double ms);
double Time_hours(double ms);
double Time_minutes(double ms);
double Time_seconds(double ms);
double Time_weekday(double ms);
char* Time_formatIso(double ms);
double Time_parseIso(const char* iso);
double Time_addSeconds(double ms, double sec);
double Time_addMinutes(double ms, double min);
double Time_addHours(double ms, double hrs);
double Time_addDays(double ms, double days);
double Time_diffMs(double a, double b);
void Time_sleep(double ms);

/* Raylib 2D graphics, input & collision runtime helpers */
char* Raylib_color(double r, double g, double b, double a);
char* Raylib_rgb(double r, double g, double b);
char* Raylib_hexColor(const char* hex);
char* Raylib_fade(const char* color, double alpha);
void Raylib_initWindow(double width, double height, const char* title);
void Raylib_closeWindow(void);
bool Raylib_isWindowReady(void);
bool Raylib_windowShouldClose(void);
void Raylib_setTargetFPS(double fps);
double Raylib_getScreenWidth(void);
double Raylib_getScreenHeight(void);
double Raylib_getFrameTime(void);
double Raylib_getFPS(void);
double Raylib_getTime(void);
void* Raylib_getCanvas(void);
void* Raylib_getContext(void);
void Raylib_beginDrawing(void);
void Raylib_endDrawing(void);
void Raylib_clearBackground(const char* color);
void Raylib_runLoop(void* callback);
void Raylib_beginMode2D(double ox, double oy, double tx, double ty, double rotation, double zoom);
void Raylib_endMode2D(void);
void Raylib_drawPixel(double x, double y, const char* color);
void Raylib_drawLine(double x1, double y1, double x2, double y2, const char* color);
void Raylib_drawLineEx(double x1, double y1, double x2, double y2, double thick, const char* color);
void Raylib_drawRectangle(double x, double y, double w, double h, const char* color);
void Raylib_drawRectangleLines(double x, double y, double w, double h, const char* color);
void Raylib_drawRectangleRounded(double x, double y, double w, double h, double roundness, const char* color);
void Raylib_drawRectangleRoundedLines(double x, double y, double w, double h, double roundness, double thick, const char* color);
void Raylib_drawRectangleGradientV(double x, double y, double w, double h, const char* top, const char* bottom);
void Raylib_drawRectangleGradientH(double x, double y, double w, double h, const char* left, const char* right);
void Raylib_drawCircle(double cx, double cy, double radius, const char* color);
void Raylib_drawCircleLines(double cx, double cy, double radius, const char* color);
void Raylib_drawCircleGradient(double cx, double cy, double radius, const char* inner, const char* outer);
void Raylib_drawEllipse(double cx, double cy, double rx, double ry, const char* color);
void Raylib_drawRing(double cx, double cy, double innerR, double outerR, double startAngle, double endAngle, const char* color);
void Raylib_drawTriangle(double x1, double y1, double x2, double y2, double x3, double y3, const char* color);
void Raylib_drawTriangleLines(double x1, double y1, double x2, double y2, double x3, double y3, const char* color);
void Raylib_drawPoly(double cx, double cy, double sides, double radius, double rotation, const char* color);
void Raylib_drawPolyLines(double cx, double cy, double sides, double radius, double rotation, const char* color);
void Raylib_drawGrid(double slices, double spacing, const char* color);
void Raylib_drawText(const char* text, double x, double y, double fontSize, const char* color);
void Raylib_drawTextEx(const char* text, double x, double y, double fontSize, const char* fontFamily, const char* color);
double Raylib_measureText(const char* text, double fontSize);
void Raylib_drawFPS(double x, double y);
bool Raylib_isKeyDown(double key);
bool Raylib_isKeyPressed(double key);
bool Raylib_isKeyReleased(double key);
double Raylib_getKeyPressed(void);
char* Raylib_getCharPressed(void);
bool Raylib_isMouseButtonDown(double btn);
bool Raylib_isMouseButtonPressed(double btn);
bool Raylib_isMouseButtonReleased(double btn);
double Raylib_getMouseX(void);
double Raylib_getMouseY(void);
double Raylib_getMouseDeltaX(void);
double Raylib_getMouseDeltaY(void);
double Raylib_getMouseWheelMove(void);
bool Raylib_checkCollisionRecs(double x1, double y1, double w1, double h1, double x2, double y2, double w2, double h2);
bool Raylib_checkCollisionCircles(double x1, double y1, double r1, double x2, double y2, double r2);
bool Raylib_checkCollisionCircleRec(double cx, double cy, double r, double rx, double ry, double rw, double rh);
bool Raylib_checkCollisionPointRec(double px, double py, double rx, double ry, double rw, double rh);
bool Raylib_checkCollisionPointCircle(double px, double py, double cx, double cy, double r);
void Raylib_playSound(double freq, double duration, const char* waveType, double volume);

/* ImGui immediate-mode UI runtime helpers */
void ImGui_init(double width, double height, const char* title);
void ImGui_newFrame(void);
bool ImGui_begin(const char* title, double x, double y, double w, double h);
void ImGui_end(void);
void ImGui_render(void);
void ImGui_runLoop(void* callback);
void ImGui_setTheme(const char* name);
char* ImGui_getTheme(void);
bool ImGui_wantCaptureMouse(void);
bool ImGui_wantCaptureKeyboard(void);
bool ImGui_isItemHovered(void);
void ImGui_sameLine(double spacing);
void ImGui_spacing(double height);
void ImGui_indent(double amount);
void ImGui_unindent(double amount);
void ImGui_columns(double count);
void ImGui_nextColumn(void);
void ImGui_separator(void);
void ImGui_text(const char* txt);
void ImGui_textColored(const char* txt, const char* color);
void ImGui_textDisabled(const char* txt);
void ImGui_textWrapped(const char* txt);
void ImGui_bulletText(const char* txt);
void ImGui_labelText(const char* label, const char* value);
void ImGui_progressBar(double fraction, const char* overlay);
bool ImGui_button(const char* label);
bool ImGui_smallButton(const char* label);
bool ImGui_coloredButton(const char* label, const char* color);
bool ImGui_checkbox(const char* label, bool checked);
bool ImGui_radioButton(const char* label, bool active);
double ImGui_sliderFloat(const char* label, double value, double minVal, double maxVal);
double ImGui_sliderInt(const char* label, double value, double minVal, double maxVal);
double ImGui_dragFloat(const char* label, double value, double speed, double minVal, double maxVal);
char* ImGui_inputText(const char* label, const char* text);
double ImGui_combo(const char* label, double selectedIndex, void* items);
char* ImGui_colorEdit(const char* label, const char* color);
bool ImGui_collapsingHeader(const char* label, bool defaultOpen);
double ImGui_tabBar(const char* id, void* tabs, double activeIndex);
void ImGui_plotLines(const char* label, void* values, double minVal, double maxVal, double height);
void ImGui_plotHistogram(const char* label, void* values, double minVal, double maxVal, double height);

#ifdef __cplusplus
}
#endif

#endif /* TL_LLVM_RUNTIME_H */
