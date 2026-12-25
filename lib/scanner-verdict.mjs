export function scannerDetectedThreat(exitCode, output) {
  return exitCode === 1 ||
    /\bInfected files:\s*[1-9]\d*/i.test(output) ||
    /\bfound\s+[1-9]\d*\s+threats?\b/i.test(output) ||
    /^\s*Threat\s*:\s*(?!none\b)[^\r\n]+/im.test(output) ||
    /\bLIST OF DETECTED THREATS\b/i.test(output);
}

export function scannerConfirmedClean(scanner, exitCode, output) {
  return scanner === "ClamAV"
    ? exitCode === 0 && /\bInfected files:\s*0\b/i.test(output)
    : exitCode === 0 && /found no threats/i.test(output);
}
