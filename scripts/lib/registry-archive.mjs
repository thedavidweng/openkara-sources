// SPDX-License-Identifier: AGPL-3.0-only
// Verifies a package archive (.tar.gz) against its registry entry.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { readTar } from "./tar.mjs";
import { sameSet } from "./registry-validate.mjs";

/**
 * Checks an archive (.tar.gz) against the registry entry for the given version.
 */
export function verifyRegistryArchive({ archivePath, version, registry }) {
  if (!archivePath) throw new Error("archivePath is required");
  if (!version) throw new Error("version is required");
  if (!registry) throw new Error("registry is required");

  const archiveBytes = readFileSync(archivePath);
  const tarBytes = gunzipSync(archiveBytes);
  const members = readTar(tarBytes, { copy: false });

  const manifestEntry = members.find((m) => m.path === "package/manifest.json");
  if (!manifestEntry) {
    throw new Error("archive does not contain package/manifest.json");
  }
  const manifest = JSON.parse(manifestEntry.data.toString("utf8"));

  let targetPkg = (registry.packages || []).find((pkg) => pkg.package_id === manifest.package_id) ?? null;
  let targetVer = targetPkg?.versions?.find((v) => v.version === version) ?? null;

  if (!targetPkg || !targetVer) {
    throw new Error(`registry entry for package "${manifest.package_id}" version "${version}" not found`);
  }

  if (archiveBytes.length !== targetVer.size) {
    throw new Error(
      `archive size mismatch: actual ${archiveBytes.length} bytes vs registry ${targetVer.size} bytes`
    );
  }

  const actualSri = "sha512-" + createHash("sha512").update(archiveBytes).digest("base64");
  if (actualSri !== targetVer.integrity) {
    throw new Error(
      `archive integrity mismatch: actual ${actualSri} vs registry ${targetVer.integrity}`
    );
  }

  const scalarChecks = [
    ["source_id", manifest.source_id, targetPkg.source_id],
    ["package_id", manifest.package_id, targetPkg.package_id],
    ["version", manifest.version, targetVer.version],
    ["minimum_host_version", manifest.minimum_host_version, targetVer.minimum_host_version],
    ["license", manifest.license, targetPkg.license],
  ];
  for (const [field, actual, expected] of scalarChecks) {
    if (actual !== expected) {
      throw new Error(`manifest ${field} mismatch: "${actual}" vs "${expected}"`);
    }
  }
  if (manifest.version !== version) {
    throw new Error(`manifest version "${manifest.version}" does not match requested version "${version}"`);
  }

  const manifestMajors = manifest.protocol?.majors || [];
  if (!sameSet(manifestMajors, targetVer.protocol_majors)) {
    throw new Error(
      `manifest protocol majors mismatch: [${manifestMajors}] vs [${targetVer.protocol_majors}]`
    );
  }

  for (const field of ["capabilities", "resource_origins", "media_origins"]) {
    if (!sameSet(manifest[field], targetVer[field])) {
      throw new Error(`manifest ${field} do not match registry ${field}`);
    }
  }

  if (manifest.manifest_version !== 1) {
    throw new Error(`manifest_version must be 1, got ${manifest.manifest_version}`);
  }
  if (!manifest.entry || !manifest.entry.endsWith(".mjs")) {
    throw new Error(`manifest entry must end with .mjs: ${manifest.entry}`);
  }
  const entryPath = `package/${manifest.entry}`;
  const entryFile = members.find((m) => m.path === entryPath && m.type === "file");
  if (!entryFile) {
    throw new Error(`manifest entry file "${entryPath}" not found in archive`);
  }
  if (manifest.runtime?.kind !== "openkara-js" || manifest.runtime?.major !== 1) {
    throw new Error("manifest runtime must be openkara-js major 1");
  }

  return {
    package_id: targetPkg.package_id,
    source_id: targetPkg.source_id,
    version: targetVer.version,
    size: archiveBytes.length,
    integrity: actualSri,
  };
}
