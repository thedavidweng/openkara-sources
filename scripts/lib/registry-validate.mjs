// SPDX-License-Identifier: AGPL-3.0-only
// Validates registry.json documents against format_version 1 rules.
import { readFileSync } from "node:fs";
import { isExactOrigin, isSemver, parseHttpsUrl } from "./host-rules.mjs";

const FORMAT_VERSION = 1;
const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
const MAX_PACKAGES = 1000;
const MAX_VERSIONS = 200;
const MAX_URLS = 8;
const MAX_PACKAGE_BYTES = 32 * 1024 * 1024;

function isValidId(id) {
  if (typeof id !== "string" || id.length === 0 || id.length > 128) return false;
  return /^[a-z0-9][a-z0-9._-]*$/.test(id);
}

function isValidSourceId(id) {
  if (typeof id !== "string" || id.length === 0 || id.length > 64) return false;
  return /^[a-z][a-z0-9_-]*$/.test(id);
}

function isValidLicense(license) {
  if (typeof license !== "string" || license.trim().length === 0 || license.length > 256) return false;
  return /^[A-Za-z0-9 .\-+:()]+$/.test(license);
}

function isValidCapability(capability) {
  if (typeof capability !== "string" || capability.length === 0 || capability.length > 64) return false;
  return /^[a-z0-9_]+$/.test(capability);
}

export function hasDuplicates(array) {
  return new Set(array).size !== array.length;
}

export function sameSet(a = [], b = []) {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

function parseSha512Sri(integrity) {
  if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) {
    return null;
  }
  const b64 = integrity.slice("sha512-".length);
  if (!/^[A-Za-z0-9+/]{86}==$/.test(b64)) {
    return null;
  }
  const buf = Buffer.from(b64, "base64");
  if (buf.length !== 64 || buf.toString("base64") !== b64) {
    return null;
  }
  return buf;
}

const ORIGIN_LIST_FIELDS = ["resource_origins", "media_origins"];

function validateVersion(ver, verPrefix, problems) {
  if (!isSemver(ver.version)) {
    problems.push(`${verPrefix}: invalid SemVer version "${ver.version}"`);
  }

  if (!isSemver(ver.minimum_host_version)) {
    problems.push(`${verPrefix}: invalid SemVer minimum_host_version "${ver.minimum_host_version}"`);
  }

  if (
    !Array.isArray(ver.protocol_majors) ||
    ver.protocol_majors.length === 0 ||
    ver.protocol_majors.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffffffff) ||
    hasDuplicates(ver.protocol_majors)
  ) {
    problems.push(`${verPrefix}: protocol_majors must be non-empty unique unsigned integers`);
  }

  if (!Number.isSafeInteger(ver.size) || ver.size <= 0 || ver.size > MAX_PACKAGE_BYTES) {
    problems.push(`${verPrefix}: size ${ver.size} must be between 1 and ${MAX_PACKAGE_BYTES} bytes`);
  }

  if (!parseSha512Sri(ver.integrity)) {
    problems.push(`${verPrefix}: invalid sha512 integrity SRI "${ver.integrity}"`);
  }

  if (!Array.isArray(ver.urls) || ver.urls.length === 0 || ver.urls.length > MAX_URLS) {
    problems.push(`${verPrefix}: urls must contain 1 to ${MAX_URLS} URLs`);
  } else {
    for (const url of ver.urls) {
      if (!parseHttpsUrl(url)) {
        problems.push(`${verPrefix}: urls entry "${url}" must be a valid HTTPS URL`);
      }
    }
  }

  for (const field of ORIGIN_LIST_FIELDS) {
    const list = ver[field];
    if (!Array.isArray(list) || hasDuplicates(list)) {
      problems.push(`${verPrefix}: ${field} must be unique`);
    } else {
      for (const origin of list) {
        if (!isExactOrigin(origin)) {
          problems.push(`${verPrefix}: ${field} entry "${origin}" must be an exact HTTPS origin`);
        }
      }
    }
  }

  if (!Array.isArray(ver.capabilities) || hasDuplicates(ver.capabilities)) {
    problems.push(`${verPrefix}: capabilities must be unique`);
  } else {
    for (const cap of ver.capabilities) {
      if (!isValidCapability(cap)) {
        problems.push(`${verPrefix}: invalid capability "${cap}"`);
      }
    }
  }
}

/**
 * Validates a Source Registry object against format_version 1 rules.
 * Returns an array of problem strings (empty if valid).
 */
export function validateRegistry(registry, documentByteLength = 0) {
  const problems = [];

  if (documentByteLength > MAX_DOCUMENT_BYTES) {
    problems.push(`document size ${documentByteLength} exceeds max ${MAX_DOCUMENT_BYTES} bytes`);
  }

  if (!registry || typeof registry !== "object") {
    return ["registry document must be an object"];
  }

  if (registry.format_version !== FORMAT_VERSION) {
    problems.push(`expected format_version ${FORMAT_VERSION}, got ${registry.format_version}`);
  }

  if (!isValidId(registry.registry_id)) {
    problems.push(`invalid registry_id "${registry.registry_id}"`);
  }

  if (typeof registry.display_name !== "string" || registry.display_name.trim().length === 0) {
    problems.push(`invalid display_name: must be a non-empty string`);
  }

  if (!parseHttpsUrl(registry.homepage)) {
    problems.push(`invalid homepage "${registry.homepage}": must be a valid HTTPS URL`);
  }

  if (!Array.isArray(registry.packages)) {
    problems.push("registry.packages must be an array");
    return problems;
  }

  if (registry.packages.length > MAX_PACKAGES) {
    problems.push(`packages count ${registry.packages.length} exceeds max ${MAX_PACKAGES}`);
  }

  const packageIds = registry.packages.map((p) => p.package_id);
  if (hasDuplicates(packageIds)) {
    problems.push("duplicate package_id found in packages");
  }

  for (let pIdx = 0; pIdx < registry.packages.length; pIdx += 1) {
    const pkg = registry.packages[pIdx];
    const prefix = `packages[${pIdx}] (${pkg?.package_id || pIdx})`;

    if (!isValidId(pkg.package_id)) {
      problems.push(`${prefix}: invalid package_id "${pkg.package_id}"`);
    }

    if (!isValidSourceId(pkg.source_id)) {
      problems.push(`${prefix}: invalid source_id "${pkg.source_id}"`);
    }

    if (typeof pkg.name !== "string" || pkg.name.trim().length === 0) {
      problems.push(`${prefix}: name must be a non-empty string`);
    }

    if (!isValidLicense(pkg.license)) {
      problems.push(`${prefix}: invalid license "${pkg.license}"`);
    }

    if (!Array.isArray(pkg.versions) || pkg.versions.length === 0) {
      problems.push(`${prefix}: versions must be a non-empty array`);
      continue;
    }

    if (pkg.versions.length > MAX_VERSIONS) {
      problems.push(`${prefix}: versions count ${pkg.versions.length} exceeds max ${MAX_VERSIONS}`);
    }

    const versionStrings = pkg.versions.map((v) => v.version);
    if (hasDuplicates(versionStrings)) {
      problems.push(`${prefix}: duplicate version found in package versions`);
    }

    for (let vIdx = 0; vIdx < pkg.versions.length; vIdx += 1) {
      const ver = pkg.versions[vIdx];
      const verPrefix = `${prefix}.versions[${vIdx}] (${ver?.version || vIdx})`;
      validateVersion(ver, verPrefix, problems);
    }
  }

  return problems;
}

/**
 * Validates a registry JSON file on disk.
 */
export function verifyRegistryFile(path) {
  const bytes = readFileSync(path);
  const text = bytes.toString("utf8");
  const doc = JSON.parse(text);
  const problems = validateRegistry(doc, bytes.length);
  if (problems.length > 0) {
    throw new Error(`registry validation failed for ${path}:\n${problems.join("\n")}`);
  }
  return doc;
}
