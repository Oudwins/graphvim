// The server keeps a file name that is not valid UTF-8 in an escaped form:
// each such byte as \xNN, and a backslash doubled before a backslash, an x
// or such a byte. A stored path holding `\\` or `\x` is in that form, which
// is not the name GitHub knows the file by; any other stored path is the
// name itself.
export const isEscaped = (path: string) => /\\[\\x]/.test(path);
