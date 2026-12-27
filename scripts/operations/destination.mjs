// A second place for a finished backup. An adapter copies a backup directory and reads its
// copy back; this one writes to another local directory. That protects against losing one
// folder, not a disk or a site: it is not off-site storage.
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { loadKeys } from "../recovery/keys.mjs";
import { openBackup, RecoveryError } from "../recovery/lib.mjs";

export function directoryDestination(root) {
  return {
    name: "local-directory",
    /** Copies under a temporary name, verifies every file, then publishes the copy. */
    async store(backupDirectory, keyring) {
      const target = path.resolve(root, path.basename(backupDirectory));
      const partial = `${target}.partial`;
      fs.mkdirSync(partial, { recursive: true, mode: 0o700 });
      const files = fs.readdirSync(backupDirectory, { recursive: true, withFileTypes: true }).filter((item) => item.isFile());
      for (const item of files) {
        const source = path.join(item.parentPath, item.name);
        const copy = path.join(partial, path.relative(backupDirectory, source));
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        await pipeline(fs.createReadStream(source), fs.createWriteStream(copy, { mode: 0o600 }));
      }
      const opened = await openBackup(partial, loadKeys({ keyring }, partial));
      await opened.verifyAll();
      if (fs.existsSync(target)) throw new RecoveryError("The secondary destination already holds a backup with that name.");
      fs.renameSync(partial, target);
      return target;
    },
  };
}
