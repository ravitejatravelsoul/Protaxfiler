import { assertProductionConfiguration } from "../../lib/deployment.mjs";

const service = process.argv[2];
if (!["app", "worker", "operations"].includes(service)) {
  throw new Error("Choose one service: app, worker or operations.");
}

assertProductionConfiguration(service);
console.log(`Production preflight passed for ${service}.`);
