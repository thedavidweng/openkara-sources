#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Validates registry.json (format_version 1) and optionally verifies a package archive.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateRegistry, verifyRegistryFile } from "./lib/registry-validate.mjs";
import { verifyRegistryArchive } from "./lib/registry-archive.mjs";

export { validateRegistry, verifyRegistryFile, verifyRegistryArchive };

function runCli() {
  const args = process.argv.slice(2);
  let registryPath = null;
  let archivePath = null;
  let version = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--archive") {
      archivePath = args[++i];
    } else if (arg === "--version") {
      version = args[++i];
    } else if (arg === "--registry") {
      registryPath = args[++i];
    } else if (!arg.startsWith("--") && !registryPath) {
      registryPath = arg;
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  if ((archivePath && !version) || (version && !archivePath)) {
    console.error("both --archive and --version must be provided together");
    process.exit(2);
  }

  if (!registryPath) {
    const defaultPath = join(process.cwd(), "registry.json");
    if (existsSync(defaultPath)) {
      registryPath = defaultPath;
    } else {
      const rootDefault = join(dirname(fileURLToPath(import.meta.url)), "..", "registry.json");
      if (existsSync(rootDefault)) {
        registryPath = rootDefault;
      } else {
        console.error("registry.json not found; specify path or run from repository root");
        process.exit(2);
      }
    }
  }

  try {
    const doc = verifyRegistryFile(registryPath);
    console.log(`registry format ok: ${doc.registry_id} (${doc.packages.length} package(s))`);

    if (archivePath && version) {
      const res = verifyRegistryArchive({ archivePath, version, registry: doc });
      console.log(`archive verified: ${res.package_id} v${res.version} (${res.size} bytes, ${res.integrity})`);
    }
  } catch (error) {
    console.error(`verify-registry failed: ${error.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
