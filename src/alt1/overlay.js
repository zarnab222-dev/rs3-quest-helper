import {PALETTE, ALT1_COLORS, mixColor} from "../palette.js";

export function overlaySubRows(subs, subDone, maxRows) {
	subs = subs || [];
	maxRows = maxRows || 4;
	var next = -1;
	for (var i = 0; i < subs.length; i++) {
		if (!subDone(i)) { next = i; break; }
	}
	var start = 0;
	if (subs.length > maxRows && next >= 0) {
		start = Math.max(0, Math.min(next - 1, subs.length - maxRows));
	}
	var end = Math.min(subs.length, start + maxRows);
	return {
		rows: subs.slice(start, end).map(function (sub, i) {
			var index = start + i;
			return { text: sub.text || "", chat: sub.chat || null, done: !!subDone(index), current: index === next };
		}),
		before: start,
		after: subs.length - end
	};
}

export function overlayCardPos(w, h, prefs = {}, alt1 = globalThis.alt1 || {}) {
	var margin = 18;
	switch (prefs.overlayPos || "tc") {
		case "tl": return { x: margin, y: margin };
		case "tr": return { x: Math.max(0, alt1.rsWidth - w - margin), y: margin };
		case "bc": return { x: Math.max(0, Math.round((alt1.rsWidth - w) / 2)), y: Math.max(0, alt1.rsHeight - h - 130) };
		case "free": return {
			x: Math.round((prefs.overlayFreeX === undefined ? 0.5 : prefs.overlayFreeX) * Math.max(0, alt1.rsWidth - w)),
			y: Math.round((prefs.overlayFreeY === undefined ? 0.05 : prefs.overlayFreeY) * Math.max(0, alt1.rsHeight - h))
		};
		default: return { x: Math.max(0, Math.round((alt1.rsWidth - w) / 2)), y: margin };
	}
}

const gold = PALETTE.gold || "#f5b841", cyan = PALETTE.cyan || "#38bdf8", muted = PALETTE.muted || "#94a3b8";
const cyanLight = PALETTE.cyanLight || "#67e8f9", base = PALETTE.base || "#0f1419";
const main = "#f8fafc";
const PROGRESS_FILL = "#38BDF8", PROGRESS_TRACK = "#1e293b";

// Vision-read dialogue option, e.g. when UI scaling keeps DialogReader from boxing the button.
export function visionOptionLabel(opt) {
	if (!opt || typeof opt !== "object") return null;
	const text = String(opt.text || "").replace(/\s+/g, " ").trim();
	const key = Number(opt.index);
	if (!text && !(key > 0)) return null;
	return "▶ PRESS " + (key > 0 ? "[" + key + "]" : "") + (text ? (key > 0 ? ": " : "") + text : "");
}

export function renderOverlayCard(step,nextStep,doneCount,total,opts={}) {
	const prefs=opts.prefs || opts;
	const tel=opts.telemetry || {};
	const canvas=opts.canvas || document.createElement("canvas");
	const width=450,pad=13,MAXH=400;
	const scale=Math.min(2,Math.max(1,(Number(prefs.overlayScale)||100)/100));
	canvas.width=Math.round(width*scale);
	let ctx=canvas.getContext("2d",{willReadFrequently:true});
	const rows=[];
	function row(text,color=main,size=14,bold=false,maxLines=1,indent=0) {
		const font=(bold?"700 ":"500 ")+size+"px 'Segoe UI', sans-serif";
		ctx.font=font;
		const words=String(text).trim().split(/\s+/);
		let line="",n=0;
		for (const word of words) {
			if (line && ctx.measureText(line+" "+word).width>width-2*pad-indent) {
				if (++n===maxLines) {line+="…";break;}
				rows.push({line,font,color,size,indent}); line="";
			}
			line+=(line?" ":"")+word;
		}
		rows.push({line,font,color,size,indent});
	}
	const badge=step?.actionLabel||"STEP";
	const actionColor=({combat:PALETTE.coral||"#f45d7e",teleport:gold,puzzle:gold,travel:muted})[step?.actionType]||cyan;
	ctx.font="700 11px 'Segoe UI', sans-serif";
	const badgeWidth=Math.ceil(ctx.measureText(badge).width)+12;
	row(step?.text || "Quest complete!",main,15,true,6,step?badgeWidth+6:0);
	if (step?.navigation?.summaryLine) row(step.navigation.summaryLine, cyan, 12, true);
	const picks=step?.chatSteps || (step?.chat || "").split(" / ").filter(Boolean).map(raw=>({raw}));
	const chainIndex = tel.chainIndex >= 0 ? tel.chainIndex : (opts.lastChainIndex ?? -1);
	const first=Math.max(0,Math.min(chainIndex-1,picks.length-4));
	picks.slice(first,first+4).forEach((pick,k)=>{
		const i=first+k,current=i===tel.chainIndex,passed=i<chainIndex;
		const number = current && tel.matchedOptionIdx >= 0 ? tel.matchedOptionIdx + 1 : pick.num;
		const label = number ? "[" + number + "] " + (pick.text ?? pick.raw) : pick.raw;
		row((current?"▶ ":passed?"✓ ":"  ")+label,current?cyan:passed?muted:main,13,current);
	});
	const subs=step?.subs || step?.sub || [];
	const windowed=overlaySubRows(subs,k=>opts.subDone?.(k) ?? opts.isSubDone?.(step,k) ?? false,4);
	if(windowed.before) row("… "+windowed.before+" earlier",muted,12);
	for(const sub of windowed.rows) row((sub.done?"[✓] ":sub.current?"▶ ":"[ ] ")+sub.text+(sub.chat?" · "+sub.chat:""),sub.done?muted:sub.current?gold:main,13,sub.current);
	if(windowed.after) row("… "+windowed.after+" more",muted,12);
	const needed=opts.sectionItems || opts.guide?.sections?.[step?.sectionIndex]?.needed;
	if(needed?.length) row("Items · "+needed.join(", "),gold,12);
	const pressLabel=visionOptionLabel(tel.visionOption);
	const bannerHeight=pressLabel?30:0;
	// Reserve the footer and banner before trimming detail rows to the logical canvas limit.
	const footerHeight = nextStep ? 18 : 0;
	let height = 47 + pad + footerHeight + bannerHeight;
	for (const [i, detail] of rows.entries()) {
		if (height + detail.size + 6 > MAXH) {
			rows.length = i;
			break;
		}
		height += detail.size + 6;
	}
	if(nextStep) row("NEXT ▶  "+(nextStep.shortHeadline || nextStep.text),muted,12,true);
	canvas.height=Math.ceil(height*scale);
	ctx=canvas.getContext("2d",{willReadFrequently:true}); ctx.scale(scale,scale);
	function panel(x,y,w,h,r) {
		ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);
		ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();
	}
	panel(1,1,width-2,height-2,8);
	ctx.fillStyle=prefs.overlayBg==="off"?"transparent":"rgba(15,20,25,1)";
	ctx.fill();ctx.lineWidth=1.5;ctx.strokeStyle=gold;ctx.stroke();
	// 3px progress bar inside the top border, inset past the 8px corner radius (no extra height).
	const progress=Math.min(1,Math.max(0,doneCount/(total||1)));
	ctx.fillStyle=PROGRESS_TRACK;ctx.fillRect(8,2,width-16,3);
	if(progress>0){ctx.fillStyle=PROGRESS_FILL;ctx.fillRect(8,2,(width-16)*progress,3);}
	const wdLive=!!tel.watchdogActive, wd=wdLive || !!tel.watchdogRunning;
	ctx.font="700 13px 'Segoe UI', sans-serif";ctx.fillStyle=gold;
	ctx.fillText(opts.questName||opts.guide?.name||"Quest helper",pad,22,wd?172:225);
	if(wd) {
		// Filled cyan pill + dark text when live, outlined when merely armed: luminance, not hue, separates them.
		const label=wdLive?"WD LIVE":"WD",pillW=wdLive?56:30,pillX=244-pillW;
		panel(pillX,9,pillW,17,6);
		if(wdLive){ctx.fillStyle=PROGRESS_FILL;ctx.fill();}
		ctx.strokeStyle=PROGRESS_FILL;ctx.stroke();
		ctx.fillStyle=wdLive?base:PROGRESS_FILL;ctx.font="700 10px 'Segoe UI', sans-serif";
		ctx.fillText(label,pillX+6,21,pillW-10);
	}
	ctx.font="700 13px 'Segoe UI', sans-serif";
	ctx.fillStyle=main;ctx.fillText(doneCount+" / "+total,250,22,60);
	const paused=tel.state==="paused" || !tel.running;
	const vision=!paused && !!tel.visionActive;
	const state=paused?"PAUSED":vision?"AUTO+VISION":tel.matchedOptionIdx>=0?"MATCHED ["+(tel.matchedOptionIdx+1)+"]":tel.auto?"AUTO • WATCHING":"WATCHING";
	panel(316,6,120,23,7);ctx.strokeStyle=vision?cyanLight:tel.running?cyan:gold;ctx.stroke();
	ctx.fillStyle=ctx.strokeStyle;ctx.font="700 11px 'Segoe UI', sans-serif";ctx.fillText(state,324,22,104);
	let y=40;
	if(pressLabel) {
		// Gold bar with dark text: luminance contrast, not hue, carries the callout.
		panel(pad,35,width-2*pad,25,5);ctx.fillStyle=gold;ctx.fillRect(pad,35,width-2*pad,25);
		ctx.lineWidth=2;ctx.strokeStyle=cyanLight;ctx.stroke();ctx.lineWidth=1.5;
		ctx.fillStyle=base;ctx.font="700 14px 'Segoe UI', sans-serif";
		ctx.fillText(pressLabel,pad+8,52,width-2*pad-16);
		y+=bannerHeight;
	}
	if(step) {
		panel(pad,y,badgeWidth,19,5);ctx.strokeStyle=actionColor;ctx.stroke();
		ctx.fillStyle=actionColor;ctx.fillText(badge,pad+6,y+14);
	}
	for(const r of rows) {y+=r.size+6;ctx.fillStyle=r.color;ctx.font=r.font;ctx.fillText(r.line,pad+r.indent,y-4,width-2*pad-r.indent);}
	return ctx.getImageData(0,0,canvas.width,canvas.height);
}

export function createOverlayController(deps={}) {
	const alt1=deps.alt1 || globalThis.alt1,lib=deps.A1lib || globalThis.A1lib;
	const REFRESH_MS = 8000, TTL_MS = 12000;
	let timer=null, cardBottom=0, lastChainIndex=-1, lastStepKey, lastGuide, groupVisible=false;
	function clearGroup(id) {
		if(!alt1?.permissionOverlay) return;
		alt1.overLaySetGroup(id);
		alt1.overLayFreezeGroup?.(id);
		alt1.overLayClearGroup(id);
		alt1.overLayRefreshGroup(id);
	}
	function clear(){
		cardBottom=0; lastChainIndex=-1;
		if (!groupVisible) return;
		groupVisible=false;
		clearGroup("rs3qh");
	}
	function flash(msg,tone="ok") {
		if(!alt1?.permissionOverlay) return;
		alt1.overLaySetGroup("rs3qh-flash");
		alt1.overLayFreezeGroup?.("rs3qh-flash");
		alt1.overLayClearGroup("rs3qh-flash");
		const color=tone==="ok"?(ALT1_COLORS.flashOk??mixColor(56,189,248)):(ALT1_COLORS.flashWarn??mixColor(245,184,65));
		const prefs = deps.getPrefs?.() || deps.prefs || {};
		const y = (prefs.overlayPos || "tc") === "tc"
			? Math.max(cardBottom + 24, Math.min(Math.round(alt1.rsHeight * 0.35), 260)) : 70;
		alt1.overLayTextEx(msg,color,18,Math.round(alt1.rsWidth/2),y,1100,"",true,true);
		alt1.overLayRefreshGroup("rs3qh-flash");
	}
	function paint(){
		const guide=deps.getGuide?.() || deps.guide;
		if(!guide || alt1?.rsLinked===false){clear();return;}
		const steps=deps.getFlatSteps?.() || deps.flatSteps || guide.sections.flatMap(s=>s.steps);
		const getStep = deps.currentStep || deps.getCurrentStep;
		const step = getStep ? getStep() : steps.find(s=>!deps.isDone?.(s));
		const index=steps.indexOf(step);
		const next=deps.getNextStep?.() ?? (index>=0 && steps.slice(index+1).find(s=>!deps.isDone?.(s)));
		const prefs=deps.getPrefs?.() || deps.prefs || {};
		if(!alt1?.permissionOverlay && !deps.canvas) return;
		try {
			const tel = deps.getTelemetry?.() || {};
			const key = step?.key ?? index;
			if (guide !== lastGuide || key !== lastStepKey || !tel.running || tel.conversationActive === false) lastChainIndex=-1;
			lastGuide=guide; lastStepKey=key;
			if (tel.chainIndex >= 0) lastChainIndex=tel.chainIndex;
			const card=renderOverlayCard(step,next,steps.filter(s=>deps.isDone?.(s)).length,steps.length,
				{prefs,guide,canvas:deps.canvas,telemetry:tel,lastChainIndex,isSubDone:deps.isSubDone});
			if(!alt1?.permissionOverlay) return card;
			const {x,y}=overlayCardPos(card.width,card.height,prefs,alt1);
			cardBottom=y+card.height;
			// Encode before freezing/clearing so the swap is atomic and flicker-free.
			const encoded = lib.encodeImageString(card);
			alt1.overLaySetGroup("rs3qh");
			alt1.overLayFreezeGroup?.("rs3qh");
			alt1.overLayClearGroup("rs3qh");
			alt1.overLayImage(x,y,encoded,card.width,TTL_MS);
			alt1.overLayRefreshGroup("rs3qh");
			groupVisible=true;
			return card;
		} catch(err) {
			if(!alt1?.permissionOverlay) throw err;
			alt1.overLaySetGroup("rs3qh");
			alt1.overLayFreezeGroup?.("rs3qh");
			alt1.overLayClearGroup("rs3qh");
			alt1.overLayTextEx(step?.shortHeadline || step?.text || "Quest complete!",mixColor(245,184,65),16,alt1.rsWidth/2,40,TTL_MS,"",true,true);
			alt1.overLayRefreshGroup("rs3qh");
			groupVisible=true;
		}
	}
	return {paint,clear,flash,overlayCardPos:(w,h,prefs)=>overlayCardPos(w,h,prefs,alt1),isRunning:()=>timer!==null,
		start(){if(timer===null){timer=setInterval(paint,REFRESH_MS);paint();}},stop(){clearInterval(timer);timer=null;clear();clearGroup("rs3qh-flash");}};
}
