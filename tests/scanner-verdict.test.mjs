import assert from "node:assert/strict";
import test from "node:test";
import { scannerConfirmedClean, scannerDetectedThreat } from "../lib/scanner-verdict.mjs";

test("scanner verdict accepts only explicit clean reports and rejects detected threats", () => {
  assert.equal(scannerConfirmedClean("ClamAV", 0, "Infected files: 0"), true);
  assert.equal(scannerConfirmedClean("ClamAV", 0, "Scan complete"), false);
  assert.equal(scannerDetectedThreat(1, "Infected files: 1"), true);
  assert.equal(scannerConfirmedClean("Microsoft Defender", 0, "found no threats."), true);
  assert.equal(scannerConfirmedClean("Microsoft Defender", 0, "Scan finished."), false);

  const defenderDetection = `found 1 threats.
LIST OF DETECTED THREATS
Threat : Virus:DOS/EICAR_Test_File`;
  assert.equal(scannerDetectedThreat(-2142236669, defenderDetection), true);
  assert.equal(scannerConfirmedClean("Microsoft Defender", -2142236669, defenderDetection), false);
});
