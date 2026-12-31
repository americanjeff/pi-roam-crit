import { plugin } from "@earendil-works/pi-roam/v1/web";

const critWeb = plugin("americanjeff.crit");

export const CritPane = critWeb.sidePart<undefined>("pane");

/** Selected review key, shared with the always-mounted opener. */
export const CritSelected = critWeb.pageSlot<string | undefined>("selected", { initial: undefined });
