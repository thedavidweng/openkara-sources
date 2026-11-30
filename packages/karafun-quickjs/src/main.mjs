// SPDX-License-Identifier: AGPL-3.0-only
import manifest from "../manifest.json" with { type: "json" };
import { createState } from "./state.mjs";
import { createAuth } from "./auth.mjs";
import { fail } from "./errors.mjs";
import { createCatalog } from "./catalog.mjs";
import { createMedia } from "./media.mjs";

export function createSource(host, state = createState()) {
  const auth = createAuth(() => host ?? openkara, state);
  return {
    describe(params) {
      if (Array.isArray(params?.protocol_majors) && !params.protocol_majors.includes(2))
        fail("incompatible_plugin");
      return {
        protocol: { major: 2, minor: manifest.protocol.minor },
        package_id: manifest.package_id,
        source_id: manifest.source_id,
        package_version: manifest.version,
        name: manifest.name,
        description: manifest.description,
        capabilities: manifest.capabilities,
        authentication: manifest.authentication,
        requires_authentication: manifest.requires_authentication,
        session: state.session,
      };
    },
    ...auth.methods,
    ...createCatalog(() => host ?? openkara, state, auth),
    ...createMedia(() => host ?? openkara, state, auth),
    "auth.complete": async () => fail("unsupported_operation"),
    api: auth.api,
    entitlement: auth.entitlement,
  };
}
export default createSource();
