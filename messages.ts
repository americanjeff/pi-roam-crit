import { LIVE_PREVIEW_DISABLED } from "./contract.ts";
import { critPlugin } from "./plugin.ts";

export const messages = critPlugin.messages({
	en: {
		title: "Crit reviews",
		loading: "Loading Crit reviews…",
		allReviews: "All reviews",
		reviewType: "Review type",
		diff: "Branch diff",
		files: "Files",
		live: "Live URL",
		preview: "HTML preview",
		plan: "Plan file",
		target: "Review target",
		start: "Start review",
		stop: "Stop review",
		dismiss: "Dismiss",
		retry: "Try again",
		unavailable: "This review couldn’t load",
		unavailableHint:
			"The review may still be starting, or its Crit process may have stopped. Try again, or choose All reviews.",
		livePreviewDisabled: LIVE_PREVIEW_DISABLED,
		empty: "No Crit reviews yet. Start one above or ask the session agent to start one.",
		approved: "approved",
		unresolved: "unresolved",
	},
	de: {
		title: "Crit reviews",
		loading: "Crit reviews werden geladen…",
		allReviews: "Alle reviews",
		reviewType: "Review-Typ",
		diff: "Branch-Diff",
		files: "Dateien",
		live: "Live-URL",
		preview: "HTML-Vorschau",
		plan: "Plan-Datei",
		target: "Review-Ziel",
		start: "Review starten",
		stop: "Review stoppen",
		dismiss: "Verwerfen",
		retry: "Erneut versuchen",
		unavailable: "Diese Review konnte nicht geladen werden",
		unavailableHint:
			"Die Review wird möglicherweise noch gestartet oder ihr Crit-Prozess wurde beendet. Versuch es erneut oder wähle Alle reviews.",
		livePreviewDisabled:
			"Live- und HTML-Vorschau-Reviews sind in Pi Roam vorübergehend deaktiviert. Verwende stattdessen ein Branch-Diff-, Datei- oder Plan-Review.",
		empty: "Noch keine Crit reviews. Starte oben einen oder bitte den Session-Agenten.",
		approved: "angenommen",
		unresolved: "unbeantwortet",
	},
});
