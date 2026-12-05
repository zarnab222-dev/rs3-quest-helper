const inAlt1 = () => !!globalThis.alt1;
function yesNo(v) {
	return v === undefined ? "?" : (v ? "yes" : "no");
}

export function diagAlt1Lines() {
	if (!inAlt1()) return ["Alt1: not detected (running in a normal browser)"];
	var lines = [
		"Alt1 version: " + (alt1.version || "?"),
		"Permissions: pixel " + yesNo(alt1.permissionPixel) + ", overlay " + yesNo(alt1.permissionOverlay) +
			", gamestate " + yesNo(alt1.permissionGameState),
		"Game linked: " + yesNo(alt1.rsLinked) +
			(alt1.rsLinked ? " (" + alt1.rsWidth + "x" + alt1.rsHeight + ")" : "")
	];
	if (alt1.rsScaling !== undefined) lines.push("Windows scaling seen by Alt1: " + alt1.rsScaling);
	if (alt1.captureMethod !== undefined) lines.push("Capture method: " + alt1.captureMethod);
	if (alt1.skinName !== undefined) lines.push("Interface skin: " + alt1.skinName);
	return lines;
}

export function captureGame() {
	if (!inAlt1()) throw new Error("not running in Alt1");
	if (!alt1.permissionPixel) throw new Error("the app has no pixel permission in Alt1");
	if (alt1.rsLinked === false) throw new Error("Alt1 is not linked to the game window");
	var img = A1lib.captureHoldFullRs();
	if (!img) throw new Error("Alt1 returned no image");
	return img;
}

// Fresh reader instances, so a check never disturbs a running Assist.
export function diagReaderLines() {
	var img;
	try {
		img = captureGame();
	} catch (e) {
		return ["Capture: skipped (" + e.message + ")"];
	}
	var lines = ["Capture: " + img.width + "x" + img.height];
	try {
		var pos = new Dialog.default().find(img);
		lines.push("Dialogue box: " + (pos
			? "found at " + pos.x + "," + pos.y + (pos.legacy ? " (legacy)" : "")
			: "not found (fine if no conversation is open; otherwise the readers can't match your interface)"));
	} catch (e) {
		lines.push("Dialogue box: check failed (" + e.message + ")");
	}
	try {
		var boxes = typeof Chatbox !== "undefined" ? new Chatbox.default().find(img) : null;
		const count = (Array.isArray(boxes) ? boxes.length : boxes?.boxes?.length) || (boxes?.mainbox ? 1 : 0);
		lines.push("Chatbox: " + (count ? count + " found" : "not found"));
	} catch (e) {
		lines.push("Chatbox: check failed (" + e.message + ")");
	}
	return lines;
}

export async function runDiagnostics(done, deps = {}) {
	if (typeof done === "object" && done) { deps = done; done = undefined; }
	var lines = [
		"RS3 Quest Helper diagnostics — " + new Date().toISOString(),
		"App: " + location.origin + location.pathname,
		"Browser: " + navigator.userAgent,
		"Online: " + yesNo(navigator.onLine)
	].concat(diagAlt1Lines(), diagReaderLines());
	var index = deps.index || null;
	lines.push("Cached quest list: " + (index && index.list
		? index.list.length + " quests, " + Math.round((Date.now() - index.ts) / 3600000) + "h old"
		: "none"));
	const lastWikiError = deps.lastWikiError;
	if (lastWikiError) {
		lines.push("Last wiki error: " + lastWikiError.msg + " (" +
			Math.round((Date.now() - lastWikiError.at) / 1000) + "s ago)");
	}
	var started = Date.now();
	try {
		const data = await (deps.wikiGet ? deps.wikiGet({action:"query", meta:"siteinfo"}) :
			fetch("https://runescape.wiki/api.php?action=query&meta=siteinfo&format=json&origin=*",{signal:AbortSignal.timeout(10000)}).then(r => r.json()));
		lines.push("Wiki: "+(data?.query ? "reachable" : "answered oddly")+" ("+(Date.now()-started)+"ms)");
	} catch (err) { lines.push("Wiki: FAILED — "+err.message); }
	const report=lines.join("\n");
	done?.(report);
	return report;
}

export function saveCapture(status = () => {}) {
	var img;
	try {
		img = captureGame();
	} catch (e) {
		status("Can't capture: " + e.message + ".");
		return;
	}
	var canvas = img.toData().toImage();
	canvas.toBlob(function (blob) {
		if (!blob) { status("Capture failed: the image could not be encoded."); return; }
		var name = "rs3qh-capture-" + new Date().toISOString().replace(/[:.]/g, "-") + ".png";
		var url = URL.createObjectURL(blob);
		var a = document.createElement("a");
		a.href = url;
		a.download = name;
		document.body.appendChild(a);
		a.click();
		a.remove();
		setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
		var msg = "Saved " + name + " (" + img.width + "x" + img.height + ") to your downloads folder.";
		// Alt1's browser may not offer a download; the clipboard is a
		// second route out (paste into an image editor and save as PNG).
		if (navigator.clipboard && typeof ClipboardItem !== "undefined") {
			navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(function () {
				status(msg + " Also copied to the clipboard.");
			}, function () { status(msg); });
		} else {
			status(msg);
		}
	}, "image/png");

}
