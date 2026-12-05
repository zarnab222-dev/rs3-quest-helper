import { NON_ITEMS } from "../parser/items.js";

export function itemIconUrl(name) {
	return "https://runescape.wiki/w/Special:FilePath/" +
		encodeURIComponent(name.replace(/ /g, "_")) + ".png";
}

export function maskStackCorner(img) {
	for (var y = 0; y < Math.min(10, img.height); y++) {
		for (var x = 0; x < Math.min(16, img.width); x++) {
			img.data[(y * img.width + x) * 4 + 3] = 0;
		}
	}
	return img;
}

export function readStackNumber(imgref, pos) {
	try {
		var font = typeof Alt1Fonts !== "undefined" ? Alt1Fonts.pixel_8px_digits : null;
		if (font && font.default) font = font.default;
		if (!font || !OCR.findChar) return null;
		var cols = [[255, 255, 0], [255, 255, 255], [0, 255, 128], [255, 165, 0]];
		function tryRead(buf) {
			// Prefer the longest digit run over any first hit — icon
			// pixels (e.g. yellow fishing bait) can fake short digits.
			var best = "";
			for (var c = 0; c < cols.length; c++) {
				var chr = OCR.findChar(buf, font, cols[c], 0, 6, buf.width - 10, buf.height - 12);
				if (!chr) continue;
				var r = OCR.readLine(buf, font, cols[c], chr.x, chr.y, true, true);
				var digits = r?.text?.replace(/[,\s]/g, "").match(/\d+(?:\.\d+)?[KM]?/i)?.[0] || "";
				if (digits.length > best.length) best = digits;
			}
			return best;
		}
		// Pass 1: the strip strictly above the icon, where the number
		// lives — this keeps the icon's own pixels out of the read.
		var d = tryRead(imgref.toData(Math.max(0, pos.x - 24), Math.max(0, pos.y - 26), 84, 30));
		// Pass 2 (fallback): a taller region in case the icon is
		// trimmed low in its slot.
		if (!d) d = tryRead(imgref.toData(Math.max(0, pos.x - 24), Math.max(0, pos.y - 26), 84, 44));
		if (!d) return null;
		const multiplier = /k$/i.test(d) ? 1000 : /m$/i.test(d) ? 1000000 : 1;
		return Math.round(parseFloat(d) * multiplier);
	} catch (e) {
		return null;
	}
}
export function currentItemNames(guide) {
	if (!guide) return [];
	var seen = Object.create(null);
	var list = [];
	(guide.sections || []).forEach(function (s) {
		(s.items || []).forEach(function (it) {
			var k = it.name.toLowerCase();
			if (NON_ITEMS.indexOf(k) !== -1) return;
			if (seen[k] === undefined) {
				seen[k] = list.length;
				list.push({ name: it.name, qty: it.qty || 1 });
			} else {
				list[seen[k]].qty = Math.max(list[seen[k]].qty, it.qty || 1);
			}
		});
	});
	return list;
}
export function createBackpackScanner(deps = {}) {
	const A1lib = deps.A1lib || globalThis.A1lib;
	const alt1 = deps.alt1 || globalThis.alt1;
	const iconCache = Object.create(null);
	const url = deps.itemIconUrl || itemIconUrl;
	function getItemIcon(name) {
		if (name in iconCache) return Promise.resolve(iconCache[name]);
		return A1lib.ImageDetect.imageDataFromUrl(url(name)).then(function (img) {
			maskStackCorner(img);
			// Nearly-black icons (e.g. charcoal) match any dark screen area,
			// so their hits cannot be trusted.
			var opaque = 0, bright = 0;
			for (var i = 0; i < img.data.length; i += 4) {
				if (img.data[i + 3] > 200) {
					opaque++;
					if (img.data[i] + img.data[i + 1] + img.data[i + 2] > 150) bright++;
				}
			}
			iconCache[name] = { img: img, reliable: opaque >= 60 && bright >= 20 };
			return iconCache[name];
		}, function () {
			delete iconCache[name];
			return null;
		});
	}
	async function scan(items, backpackOnly = false) {
		if (!alt1?.permissionPixel || alt1.rsLinked === false) throw Error("Backpack scanning needs a linked Alt1 window and pixel permission.");
		const icons = await Promise.all(items.map(it => getItemIcon(it.name)));
		const capture = A1lib.captureHoldFullRs();
		const box = deps.getBackpackBounds?.(capture) ?? deps.getPrefs?.()?.backpackBounds ?? deps.backpackBounds;
		const bounded = box && [box.x,box.y,box.width,box.height].every(Number.isFinite) && box.width > 0 && box.height > 0 && box.x >= 0 && box.y >= 0 && box.x + box.width <= capture.width && box.y + box.height <= capture.height;
		return items.map(({name,qty=1},i) => {
			const icon = icons[i];
			if (!icon?.reliable || (backpackOnly && !bounded)) return {name,state:"unknown"};
			let hits;
			try { hits=bounded ? capture.findSubimage(icon.img,box.x,box.y,box.width,box.height) : capture.findSubimage(icon.img); }
			catch { return {name,state:"unknown"}; }
			if (!hits.length) return {name,state:"missing",count:0};
			const count=hits.length>=qty ? hits.length : readStackNumber(capture,hits[0]);
			const state=count===null ? "unknown" : count>=qty ? "ok" : "missing";
			return {name,state,count};
		});
	}
	async function itemPresence(name) {
		const [result]=await scan([{name}],false);
		return result.state==="unknown" ? null : result.state==="ok";
	}
	return {scan,scanBackpack:scan,itemPresence,getItemIcon};
}
