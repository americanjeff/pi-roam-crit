import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useEvents, useHeld, useMessages, usePageSlot } from "@earendil-works/pi-roam/v1/web";
import {
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type SVGProps, useEffect, useEffectEvent, useRef, useState } from "react";
import { type CritReview, CritReviews, type CritTarget, critReviewPath, isLiveOrPreviewReview } from "./contract.ts";
import { CritPane, CritSelected } from "./contract.web.ts";
import { useReviewRelay } from "./frame-relay.ts";
import { messages } from "./messages.ts";

function CritLogoIcon({ width = 20, height = 20, ...props }: SVGProps<SVGSVGElement>) {
	return (
		<svg
			{...props}
			xmlns="http://www.w3.org/2000/svg"
			width={width}
			height={height}
			viewBox="94.068 41.568 548.864 548.864"
			aria-hidden="true"
			focusable="false"
		>
			<svg
				x="120"
				y="100"
				width="400"
				height="436"
				viewBox="60 -1150 1100 1200"
				preserveAspectRatio="xMidYMid meet"
				color="#836042"
			>
				<title>Crit C</title>
				<g transform="scale(1,-1)">
					<path
						d="M628 -22Q459 -22 336.5 50.5Q214 123 147.5 252.5Q81 382 81 554Q81 727 147.5 857.0Q214 987 336.5 1059.5Q459 1132 628 1132Q827 1132 960.0 1032.5Q1093 933 1125 760L846 708Q827 795 772.5 845.5Q718 896 631 896Q511 896 449.0 801.5Q387 707 387 555Q387 405 449.0 309.5Q511 214 631 214Q718 214 774.0 266.5Q830 319 848 409L1127 358Q1095 181 962.0 79.5Q829 -22 628 -22Z"
						fill="#836042"
					/>
				</g>
			</svg>
			<circle cx="555" cy="455" r="55" fill="#836042" />
			<svg
				x="255"
				y="245"
				width="130"
				height="130"
				viewBox="0 0 560 560"
				preserveAspectRatio="xMidYMid meet"
				shapeRendering="crispEdges"
			>
				<title>Pi Roam mark</title>
				<path fill="#836042" d="M560 560H420V280H560V560Z" />
				<path fill="#836042" d="M420 0V280H280V140H0V0H420Z" />
				<path fill="#836042" d="M140 560H0V140H140V280H280V420H140V560Z" />
			</svg>
		</svg>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(SessionParts, [
		sidePart({
			token: CritPane,
			title: messages.message("title"),
			icon: CritLogoIcon,
			component: CritPaneView,
			commands: CritReviewCommands,
		}),
	]);
	self.contribute(Translations, messages.translations);
});

type Mode = "diff" | "files" | "plan";

const NO_READ = [] as const;

function CritReviewCommands({ session, open }: SideCommandsProps<undefined>) {
	const hold = useHeld(CritReviews, { session }, NO_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	const [, setSelected] = usePageSlot(CritSelected, session);
	useEvents(read?.started, ({ value }) => {
		setSelected(value.key);
		open();
	});

	return null;
}

function CritPaneView({ session }: SidePartProps<undefined>) {
	const hold = useHeld(CritReviews, { session }, ["reviews"]);
	const { t } = useMessages(messages);
	const [selected, setSelected] = usePageSlot(CritSelected, session);
	const [showList, setShowList] = useState(false);
	const [dismissed, setDismissed] = useState(false);
	const [revision, setRevision] = useState(0);
	const [mode, setMode] = useState<Mode>("diff");
	const [value, setValue] = useState("");
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	const write = hold.kind === "ready" ? hold.held.can.write : undefined;
	const action = useAction(write);
	const reviews = hold.kind === "ready" ? hold.held.data.reviews.rows : [];

	useEvents(read?.started, ({ value }) => {
		setSelected(value.key);
		setShowList(false);
		setDismissed(false);
		setRevision((value) => value + 1);
	});

	useEffect(() => {
		if (hold.kind !== "ready") return;
		if (showList || dismissed) return;
		if (selected !== undefined && reviews.some((review) => review.key === selected)) return;
		setSelected(reviews.find((review) => review.status !== "stopped")?.key ?? reviews[0]?.key);
	}, [hold, reviews, selected, showList, dismissed, setSelected]);

	if (hold.kind === "loading") return <p>{t("loading")}</p>;
	if (hold.kind === "failed" || hold.kind === "unavailable")
		return <ErrorLine text={hold.kind === "failed" ? hold.error : hold.why} />;
	const current = showList || dismissed ? undefined : reviews.find((review) => review.key === selected);
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 8, height: "100%", minHeight: 0, flex: 1 }}>
			<div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
				<strong>{t("title")}</strong>
				{!showList && reviews.length > 0 ? (
					<button
						type="button"
						onClick={() => {
							setShowList(true);
							setDismissed(false);
							setSelected(undefined);
						}}
					>
						{t("allReviews")}
					</button>
				) : null}
			</div>
			{current === undefined ? (
				<>
					{dismissed ? <p>{t("empty")}</p> : null}
					{dismissed ? null : (
						<ReviewList
							reviews={reviews}
							selected={selected}
							onSelect={(key) => {
								setSelected(key);
								setShowList(false);
								setDismissed(false);
							}}
						/>
					)}
					{write !== undefined ? (
						<form
							style={{ display: "grid", gap: 6 }}
							onSubmit={(event) => {
								event.preventDefault();
								const target = targetOf(mode, value);
								void action
									.run((ctx) => write.start({ target }, ctx))
									.then((result) => {
										if (result.kind === "done") {
											setSelected(result.value.key);
											setShowList(false);
											setDismissed(false);
											setValue("");
										}
									});
							}}
						>
							<select
								aria-label={t("reviewType")}
								value={mode}
								onChange={(event) => setMode(event.target.value as Mode)}
							>
								<option value="diff">{t("diff")}</option>
								<option value="files">{t("files")}</option>
								<option value="plan">{t("plan")}</option>
							</select>
							{mode !== "diff" ? (
								<input
									aria-label={t("target")}
									value={value}
									onChange={(event) => setValue(event.target.value)}
									placeholder={mode === "files" ? "src/app.ts" : "path"}
									required
								/>
							) : null}
							<button type="submit" disabled={action.pending}>
								{t("start")}
							</button>
						</form>
					) : null}
				</>
			) : (
				<ReviewFrame
					key={`${current.key}:${current.port}:${current.pid}:${revision}`}
					session={session}
					review={current}
					onDismiss={() => {
						setDismissed(true);
						setSelected(undefined);
						setShowList(false);
					}}
					onStop={
						write === undefined
							? undefined
							: () =>
									void action
										.run((ctx) => write.stop({ key: current.key }, ctx))
										.then((result) => {
											if (result.kind === "done") {
												setSelected(undefined);
												setShowList(true);
												setDismissed(false);
											}
										})
					}
				/>
			)}
			<ErrorLine text={action.error} />
		</div>
	);
}

function ReviewList({
	reviews,
	selected,
	onSelect,
}: {
	readonly reviews: readonly CritReview[];
	readonly selected: string | undefined;
	readonly onSelect: (key: string) => void;
}) {
	const { t } = useMessages(messages);
	if (reviews.length === 0) return <p>{t("empty")}</p>;
	return (
		<ul style={{ display: "grid", gap: 4, margin: 0, padding: 0, listStyle: "none" }}>
			{reviews.map((review) => (
				<li key={review.key}>
					<button
						type="button"
						onClick={() => onSelect(review.key)}
						style={{ textAlign: "left", width: "100%", fontWeight: selected === review.key ? 700 : 400 }}
					>
						{review.branch || review.cwd} · {review.status}
						{review.approved === true ? ` · ${t("approved")}` : ""}
						{review.unresolved > 0 ? ` · ${review.unresolved} ${t("unresolved")}` : ""}
					</button>
				</li>
			))}
		</ul>
	);
}

export function ReviewFrame({
	session,
	review,
	onDismiss,
	onStop,
}: {
	readonly session: SessionId;
	readonly review: CritReview;
	readonly onDismiss: (() => void) | undefined;
	readonly onStop: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(CritReviews, { session }, NO_READ);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	const ticketAction = useAction(read);
	const frame = useRef<HTMLIFrameElement>(null);
	const [ticket, setTicket] = useState<string>();
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const unsupported = isLiveOrPreviewReview(review);
	const canTicket = !unsupported && read?.ticket !== undefined;
	const loadTicket = useEffectEvent(async () => {
		if (unsupported) return;
		setTicket(undefined);
		if (read?.ticket === undefined) {
			setFailed(true);
			return;
		}
		const result = await ticketAction.overlap((ctx) => read.ticket!({ key: review.key }, ctx));
		if (result.kind === "done") {
			setFailed(false);
			setTicket(result.value);
		} else setFailed(true);
	});
	useReviewRelay(frame, session, review.key, unsupported ? undefined : ticket);
	useEffect(() => {
		if (unsupported) return;
		if (canTicket) void loadTicket();
		else setFailed(true);
	}, [canTicket, unsupported]);
	const reload = () => {
		setFailed(false);
		setAttempt((value) => value + 1);
		if (ticket === undefined) void loadTicket();
	};
	const active = review.status === "starting" || review.status === "open";
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minHeight: 0 }}>
			<div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
				<span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{review.reviewPath}</span>
				{active && onStop !== undefined ? (
					<button type="button" onClick={onStop}>
						{t("stop")}
					</button>
				) : null}
				{onDismiss !== undefined ? (
					<button type="button" onClick={onDismiss}>
						{t("dismiss")}
					</button>
				) : null}
			</div>
			{failed || unsupported ? (
				<output
					style={{
						display: "grid",
						placeItems: "center",
						flex: 1,
						minHeight: 0,
						padding: 24,
						textAlign: "center",
					}}
				>
					<strong>{t("unavailable")}</strong>
					<p style={{ maxWidth: 360, margin: 0 }}>
						{unsupported ? t("livePreviewDisabled") : t("unavailableHint")}
					</p>
					{unsupported ? null : (
						<button type="button" onClick={reload}>
							{t("retry")}
						</button>
					)}
				</output>
			) : ticket === undefined ? (
				<output style={{ flex: 1, minHeight: 0, padding: 24 }}>{t("loading")}</output>
			) : (
				<iframe
					ref={frame}
					key={`${review.key}:${review.port}:${review.pid}:${attempt}`}
					src={critReviewPath(session, review.key, reviewMode(review))}
					title={`${t("title")} ${review.key}`}
					sandbox="allow-scripts allow-forms allow-modals allow-popups"
					referrerPolicy="no-referrer"
					style={{ border: 0, width: "100%", flex: 1, minHeight: 0 }}
					onError={() => setFailed(true)}
				/>
			)}
		</div>
	);
}

function reviewMode(review: CritReview): "live" | "preview" | undefined {
	if (review.args.includes("--live-origin")) return "live";
	if (review.args.includes("--preview-file")) return "preview";
	return undefined;
}

function targetOf(mode: Mode, value: string): CritTarget {
	switch (mode) {
		case "diff":
			return { kind: "diff" };
		case "files":
			return { kind: "files", paths: [value] };
		case "plan":
			return { kind: "plan", path: value };
	}
}
