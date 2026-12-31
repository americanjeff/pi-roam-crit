// Keep name declarations in a dependency-free module to avoid import cycles (writing-plugins.md, step 1).

import { plugin } from "@earendil-works/pi-roam/v1";

export const critPlugin = plugin("americanjeff.crit");
