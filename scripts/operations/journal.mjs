// What could not be written to the database, kept until it can be.
import fs from "node:fs";
import path from "node:path";

const file = (directory, name) => path.join(directory, name);

export function readState(directory, name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(directory, name), "utf8"));
  } catch {
    return fallback;
  }
}

export function writeState(directory, name, value) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = file(directory, `${name}.${process.pid}.tmp`);
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file(directory, name));
}
