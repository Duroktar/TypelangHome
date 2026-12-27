// Self-Host Pass 0: Driver, CLI args, file I/O, diagnostics, and char codes
import FS
import IO
import OS

function formatDiagnostic(file: string, line: number, col: number, msg: string): string {
  return file + ":" + to_string(line) + ":" + to_string(col) + ": error: " + msg;
}

let argv = OS.args();
let argc = OS.argCount();
println("pass0:argc=" + to_string(argc));

let srcPath = argc > 0 ? argv[0] : "sample.tl";
let src = FS.readFile(srcPath);
let firstCode = String.charCodeAt(src, 0);
let roundTrip = String.fromCharCode(65);
println("pass0:first=" + to_string(firstCode) + ":char=" + roundTrip);

let out = "ok:" + src;
FS.writeFile("out.txt", out);
if (String.len(src) == 0) {
  IO.eprintln(formatDiagnostic(srcPath, 1, 1, "empty input"));
}
println("pass0:done");
