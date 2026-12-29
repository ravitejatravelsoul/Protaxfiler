// Prepares the release and recovery rehearsal: builds the previous release and this one, and
// leaves the previous release's own files beside them. Then: npm run test:rehearsal
//
//   node infra/staging/rehearsal.mjs prepare
//   node infra/staging/rehearsal.mjs clean     removes the rehearsal's containers, volumes and files
//
// Everything it creates is named protaxfiler-rehearsal or protaxfiler-replacement. It does not
// touch the staging or development installations.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The last released commit. Set PTF_PREVIOUS_RELEASE to rehearse from another one.
export const previousRelease = process.env.PTF_PREVIOUS_RELEASE ?? "8e219511e43a12be2c26587c1a575063d3979dc5";
export const directory = path.join(os.tmpdir(), "protaxfiler-rehearsal");
export const projects = ["protaxfiler-rehearsal", "protaxfiler-replacement"];

const docker = (args, options = {}) => execFileSync("docker", args, { encoding: "utf8", ...options });

export function clean() {
  for (const project of projects) {
    const filter = ["--filter", `label=com.docker.compose.project=${project}`];
    for (const [list, remove] of [[["ps", "-aq"], ["rm", "-f"]], [["volume", "ls", "-q"], ["volume", "rm"]], [["network", "ls", "-q"], ["network", "rm"]]]) {
      const found = docker([...list, ...filter]).split("\n").filter(Boolean);
      if (found.length) docker([...remove, ...found], { stdio: "ignore" });
    }
  }
  fs.rmSync(directory, { recursive: true, force: true });
}

const build = (tag, context) => new Promise((resolve, reject) => {
  spawn("docker", ["build", "-q", "-t", tag, "-f", path.join(context, "infra", "staging", "Dockerfile"), context], { stdio: "inherit" })
    .on("error", reject).on("exit", (code) => code === 0 ? resolve() : reject(new Error(`Building ${tag} failed.`)));
});

async function prepare() {
  clean();
  const previous = path.join(directory, "previous");
  fs.mkdirSync(previous, { recursive: true });
  // Without line-ending conversion, so the files are the ones that were released.
  const archive = path.join(directory, "previous.tar");
  execFileSync("git", ["-c", "core.autocrlf=false", "archive", "-o", archive, previousRelease]);
  execFileSync("tar", ["-xf", "previous.tar", "-C", "previous"], { cwd: directory });
  fs.rmSync(archive);
  await Promise.all([build("protaxfiler-staging:previous", previous), build("protaxfiler-staging:local", process.cwd())]);
}

if (process.argv[2] === "clean") clean();
if (process.argv[2] === "prepare") prepare().catch((error) => { console.error(error.message); process.exitCode = 1; });
