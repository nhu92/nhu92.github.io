(() => {
  "use strict";
  const byId = (id) => document.getElementById(id);
  const panel = byId("targetNetwork");
  if (!panel) return;
  const search = byId("targetNetworkSearch"), matches = byId("targetNetworkMatches");
  const state = byId("targetNetworkState"), detail = byId("targetNetworkDetail");
  const svg = byId("targetNetworkCanvas"), layer = byId("targetNetworkLayer");
  const caption = byId("targetNetworkCaption"), zoomIn = byId("targetNetworkIn");
  const zoomOut = byId("targetNetworkOut"), reset = byId("targetNetworkReset");
  const svgNS = "http://www.w3.org/2000/svg";
  const compact = window.matchMedia("(max-width: 700px)");
  const kinds = { author: "Author", affiliation: "Reported affiliation", listed: "Paper-listed group", paper: "Paper" };
  const relations = { coauthor: "Coauthors", affiliation: "Reported affiliations", paper: "Papers and bylines", listed: "Groups listed on a paper" };
  let corpus, graph, active = new Set(), focus = "", initialized = false;
  let bounds, view, pan;

  const trim = (v) => typeof v === "string" ? v.trim().replace(/\s+/gu, " ") : "";
  const norm = (v) => trim(v).normalize("NFKC").toLocaleLowerCase("en-US");
  const words = (v) => norm(v).normalize("NFKD").replace(/\p{M}/gu, "");
  const ranked = (a,b) => a.label.localeCompare(b.label);
  const hasFullName = (v) => (v.match(/[\p{L}]{2,}/gu) || []).length >= 2;
  const person = (v) => /^.{3,125}$/u.test(v) && (v.match(/[\p{L}]+/gu) || []).length >= 2 && /[\p{L}]{2,}/u.test(v) && !/\bet\s+al\b|consortium|collaborators|working group/iu.test(v);
  const short = (v,n) => [...v].length > n ? [...v].slice(0,n-1).join("") + "…" : v;
  const validOrcid = (v) => (trim(v).match(/^(?:https:\/\/orcid\.org\/)?(\d{4}-\d{4}-\d{4}-\d{3}[\dX])$/i) || [])[1]?.toUpperCase() || "";
  const validRor = (v) => (norm(v).match(/^(?:https:\/\/ror\.org\/)?(0[0-9a-z]{8})$/) || [])[1] || "";

  function el(tag, text, className) {
    const n = document.createElement(tag);
    if (text) n.textContent = text;
    if (className) n.className = className;
    return n;
  }

  function element(tag, attrs, content) {
    const n = document.createElementNS(svgNS, tag);
    Object.entries(attrs).forEach(([k,v]) => n.setAttribute(k,String(v)));
    if (content) n.textContent = content;
    return n;
  }

  function link(url, label) {
    const a = el("a",label);
    a.href = url;
    return a;
  }

  function affiliationsOf(raw,affiliationIds) {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const name = trim(item.name), lab = trim(item.lab);
      if (!name) return [];
      const knownIds = affiliationIds.get(norm(name));
      const ror = validRor(item.ror) || (knownIds?.size === 1 ? knownIds.values().next().value : "");
      return [{ key: "affiliation:" + (ror ? "ror:" + ror : norm(name)) + (lab ? "/lab:" + norm(lab) : ""),
        label: lab && norm(name) !== norm(lab) ? lab + ", " + name : name }];
    });
  }

  function fallbackAuthors(text) {
    return trim(text).split(/\s*(?:[&,;]|\band\b)\s*/iu)
      .map((name) => trim(name.replace(/\s+et\s+al\.?$/iu,"")))
      .filter(person);
  }

  function build(entries) {
    const entities = new Map(), papers = new Map(), buckets = new Map(), orcids = new Map();
    const affiliationIds = new Map();
    entries.forEach((entry) => entry.contributors.forEach((contributor) => {
      if (!Array.isArray(contributor?.affiliations)) return;
      contributor.affiliations.forEach((item) => {
        const key = norm(item?.name), ror = validRor(item?.ror);
        if (!key || !ror) return;
        if (!affiliationIds.has(key)) affiliationIds.set(key,new Set());
        affiliationIds.get(key).add(ror);
      });
    }));
    let authorN = 0;
    const ensure = (key,kind,label) => {
      if (!entities.has(key)) entities.set(key,{ key,kind,label,papers:new Set() });
      return entities.get(key);
    };
    entries.forEach((entry,idx) => {
      const p = ensure("paper:"+idx,"paper",entry.title);
      p.entry = entry;
      p.papers.add(entry);
      p.people = [];
      p.groups = [];
      papers.set(entry,p);
      const structural = entry.contributors
        .map((c) => c && ({ name:trim(c.name), orcid:validOrcid(c.orcid), affs:affiliationsOf(c.affiliations,affiliationIds) }))
        .filter((c) => c && person(c.name));
      const seen = new Set(structural.map((c) => norm(c.name)));
      const raw = structural.concat(entry.contributorCoverage === "complete" && structural.length
        ? [] : fallbackAuthors(entry.authors).filter((name) => !seen.has(norm(name))).map((name) => ({name, affs:[], orcid:""})));
      const names = new Set(raw.map((c) => norm(c.name)));
      const used = new Set();
      raw.forEach((c) => {
        const nameKey = norm(c.name);
        if (used.has(c.orcid || nameKey)) return;
        used.add(c.orcid || nameKey);
        if (!buckets.has(nameKey)) buckets.set(nameKey, []);
        buckets.get(nameKey).push({ c, p, peers:[...names].filter((name) => name !== nameKey) });
      });
      const groups = trim(entry.group).split(/\s*;\s*/u).map((group) => trim(group.replace(/\s*,?\s+and collaborators$/iu,"")));
      groups.filter((label) => label && label.length <= 240 && !/^(?:and )?(collaborators|not reported|unknown)$/iu.test(label)).forEach((label) => {
        const group = ensure("listed:"+norm(label),"listed",label);
        if (!p.groups.includes(group)) p.groups.push(group);
        group.papers.add(entry);
      });
    });

    const addOccurrence = (entity, occurrence) => {
      const {c,p,peers} = occurrence;
      entity.papers.add(p.entry);
      peers.forEach((peer) => entity.peers.add(peer));
      const affs = c.affs.map(({key,label}) => ensure(key,"affiliation",label));
      affs.forEach((aff) => { entity.affKeys.add(aff.key); aff.papers.add(p.entry); });
      p.people.push({ entity, affs });
    };
    const newAuthor = (c) => {
      const e = ensure(c.orcid ? "author:orcid:"+c.orcid : "author:"+(++authorN),"author",c.name);
      if (!e.peers) { e.peers = new Set(); e.affKeys = new Set(); e.orcid = c.orcid; }
      return e;
    };

    // Establish verified identities independently of the order of papers.
    for (const occurrences of buckets.values()) {
      occurrences.filter(({c}) => c.orcid).forEach((o) => {
        if (!orcids.has(o.c.orcid)) orcids.set(o.c.orcid,newAuthor(o.c));
        o.entity = orcids.get(o.c.orcid);
        addOccurrence(o.entity,o);
      });
    }
    for (const occurrences of buckets.values()) {
      const candidates = new Set(occurrences.map((o) => o.entity).filter(Boolean));
      for (const occurrence of occurrences.filter((o) => !o.entity)) {
        const {c,p,peers} = occurrence;
        const valid = hasFullName(c.name) ? [...candidates].filter((e) => !e.papers.has(p.entry) &&
          (c.affs.some((aff) => e.affKeys.has(aff.key)) ||
           peers.filter((peer) => e.peers.has(peer)).length >= 2)) : [];
        const e = valid.length === 1 ? valid[0] : newAuthor(c);
        addOccurrence(e,occurrence);
        candidates.add(e);
      }
      if (candidates.size > 1) for (const candidate of candidates) candidate.ambiguous = true;
    }
    return { entities,papers };
  }

  const visible = (entity) => [...entity.papers].some((p) => active.has(p));
  const activePapers = (entity) => [...entity.papers].filter((p) => active.has(p));

  function getNeighbors(subject) {
    const result = new Map();
    const add = (entity,type,paper) => {
      if (!entity || entity === subject) return;
      const key = type + ":" + entity.key;
      if (!result.has(key)) result.set(key,{ entity,type,evidence:new Set() });
      result.get(key).evidence.add(paper);
    };
    for (const entry of activePapers(subject)) {
      const paper = graph.papers.get(entry);
      const people = paper.people;
      if (subject.kind === "author") {
        add(paper,"paper",entry);
        people.forEach(({entity,affs}) => {
          if (entity !== subject) add(entity,"coauthor",entry);
          else affs.forEach((aff) => add(aff,"affiliation",entry));
        });
      } else if (subject.kind === "affiliation") {
        add(paper,"paper",entry);
        people.filter(({affs}) => affs.includes(subject)).forEach(({entity}) => add(entity,"affiliation",entry));
      } else if (subject.kind === "listed") {
        add(paper,"listed",entry);
      } else {
        people.forEach(({entity,affs}) => {
          add(entity,"paper",entry);
          affs.forEach((aff) => add(aff,"affiliation",entry));
        });
        paper.groups.forEach((group) => add(group,"listed",entry));
      }
    }
    return [...result.values()].sort((a,b) => b.evidence.size - a.evidence.size || ranked(a.entity,b.entity));
  }

  function satSample(neighbors,max) {
    const lists = Object.keys(relations).map((type) => neighbors.filter((n) => n.type === type));
    const out = [];
    while (out.length < max && lists.some((l) => l.length)) {
      for (const l of lists) if (out.length < max && l.length) out.push(l.shift());
    }
    return out;
  }

  function select(key, moveFocus = false) {
    focus = key;
    show();
    if (moveFocus) detail.querySelector("h3")?.focus();
  }

  function svgNode(entity,x,y,w,type,center) {
    const g = element("g", { class:"network-node network-"+type+(center?" network-node-center":""),
      role:"button", tabindex:"0", "aria-label":(center ? "Selected: " : "Explore ")+kinds[entity.kind]+": "+entity.label });
    g.append(
      element("title",{},entity.label),
      element("rect",{x:x-w/2,y:y-20,width:w,height:40,rx:8}),
      element("circle",{cx:x-w/2+12,cy:y,r:4}),
      element("text",{x:x-w/2+23,y:y-1},short(entity.label,center ? (compact.matches ? 21:28) : (compact.matches ? 15:25))),
      element("text",{class:"network-node-type",x:x-w/2+23,y:y+13},kinds[entity.kind])
    );
    const choose = () => center ? detail.querySelector("h3")?.focus() : select(entity.key,true);
    g.addEventListener("click",choose);
    g.addEventListener("keydown",(e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      choose();
    });
    return g;
  }

  function updateView() {
    svg.setAttribute("viewBox",[view.x,view.y,view.w,view.h].join(" "));
    zoomIn.disabled = view.w <= bounds.w * .61;
    zoomOut.disabled = view.w >= bounds.w * 1.29;
  }
  function resetView() {
    if (!bounds) return;
    view = { x:0,y:0,...bounds };
    updateView();
  }
  function changeZoom(factor) {
    if (!view) return;
    const scale = Math.min(1.3,Math.max(.60,view.w / bounds.w * factor));
    const w = bounds.w * scale, h = bounds.h * scale;
    view = {x:view.x+(view.w-w)/2,y:view.y+(view.h-h)/2,w,h};
    updateView();
  }

  function draw(subject,neighbors) {
    const small = compact.matches, w = small ? 465 : 735, h = small ? 430 : 440;
    const sample = satSample(neighbors,small ? 8 : 12);
    const band = [sample.filter((_,i) => i%2===0),sample.filter((_,i) => i%2===1)];
    bounds = {w,h};
    layer.replaceChildren();
    const paths = [], nodes = [];
    band.forEach((items,side) => items.forEach((item,i) => {
      const y = h/2 + (i - (items.length-1)/2)*(small ? 74 : 64);
      const span = Math.abs(y-h/2);
      const dx = (small ? 150:232) - span*(small ? .15:.25);
      const x = w/2 + (side ? dx : -dx);
      const nodeW = small ? 142 : 209;
      paths.push(element("path",{class:"network-line network-"+item.type,
        d:"M "+(w/2)+" "+(h/2)+" Q "+x+" "+(h/2)+" "+x+" "+y,"aria-hidden":"true"}));
      nodes.push(svgNode(item.entity,x,y,nodeW,item.type,false));
    }));
    layer.append(...paths,svgNode(subject,w/2,h/2,small ? 153:217,"center",true),...nodes);
    caption.textContent = "Showing "+sample.length+" of "+neighbors.length+
      " direct connections. Select a node to recenter. Drag empty space to pan; all connections also appear in the list.";
    resetView();
  }

  function paperList(entries) {
    const list = el("ul");
    [...entries].sort((a,b) => b.date.localeCompare(a.date)).forEach((entry) => {
      const row = el("li");
      row.append(link(entry.url,entry.title));
      list.append(row);
    });
    return list;
  }

  function renderDetail(subject,neighbors) {
    const title = el("h3",subject.label);
    title.tabIndex = -1;
    detail.replaceChildren(el("div",kinds[subject.kind],"network-label"),title);
    if (subject.orcid) {
      const line = el("p");
      line.append(link("https://orcid.org/"+subject.orcid,"ORCID "+subject.orcid));
      detail.append(line);
    }
    if (subject.ambiguous && subject.kind === "author") detail.append(el("p","Some records with this name are kept separate because their identities could not be matched confidently.","network-meta"));
    if (subject.kind === "listed") detail.append(el("p","Listed on these papers. No author-level affiliation is inferred.","network-meta"));
    if (subject.kind === "paper") {
      const links = el("p");
      links.append(link(subject.entry.url,"Read the paper"));
      if (subject.entry.contributorSource && subject.entry.contributorSource !== subject.entry.url)
        links.append(" · ",link(subject.entry.contributorSource,"Contributor source"));
      detail.append(links);
    }
    detail.append(el("p",activePapers(subject).length + " source paper" +
      (activePapers(subject).length === 1 ? "" : "s") + " in the current view.","network-meta"));
    for (const [kind,label] of Object.entries(relations)) {
      const records = neighbors.filter((n) => n.type === kind);
      if (!records.length) continue;
      const list = el("ul");
      records.forEach(({entity,evidence}) => {
        const row = el("li"), header = el("div","","network-connection-name");
        const pivot = el("button",entity.label,"network-pivot");
        pivot.type = "button";
        pivot.addEventListener("click",() => select(entity.key,true));
        header.append(pivot);
        row.append(header);
        if (entity.kind === "paper") row.append(link(entity.entry.url,"Read the paper"));
        else {
          const evidenceDetail = el("details","","network-evidence");
          evidenceDetail.append(el("summary",evidence.size+" supporting paper"+(evidence.size === 1 ? "" : "s")),paperList(evidence));
          row.append(evidenceDetail);
        }
        list.append(row);
      });
      detail.append(el("h4",label+" ("+records.length+")"),list);
    }
    if (!neighbors.length) detail.append(el("p","There are no direct connections in the current literature filters.","network-meta"));
  }

  function updateMatches() {
    const tokens = words(search.value).split(/\s+/u).filter(Boolean);
    matches.replaceChildren();
    if (!tokens.length || !graph) return;
    const options = [...graph.entities.values()].filter((e) => visible(e) &&
      tokens.every((token) => words(e.label+" "+kinds[e.kind]+" "+(e.entry?.doi || "")).includes(token)));
    options.sort((a,b) => Number(words(b.label).startsWith(tokens.join(" "))) -
      Number(words(a.label).startsWith(tokens.join(" "))) ||
      activePapers(b).length-activePapers(a).length || ranked(a,b));
    if (!options.length) { matches.append(el("p","No matches within the current literature filters.","network-meta")); return; }
    const list = el("ul");
    options.slice(0,7).forEach((e) => {
      const row = el("li"), button = el("button",e.label);
      button.type = "button";
      button.append(el("span"," · "+kinds[e.kind]+(e.ambiguous ? " · "+short(activePapers(e)[0]?.title || "",36) : ""),"network-label"));
      button.addEventListener("click",() => { search.value = ""; updateMatches(); select(e.key,true); });
      row.append(button); list.append(row);
    });
    matches.append(list);
    if (options.length > 7) matches.append(el("p","Showing 7 of "+options.length+". Type more to narrow the search.","network-meta"));
  }

  function chooseDefault() {
    const authored = [...graph.entities.values()].filter((e) => e.kind === "author" && visible(e));
    const named = authored.find((e) => norm(e.label) === "nan hu" &&
      activePapers(e).some((p) => /\bsprout\b/iu.test(p.title)));
    if (named) return named;
    authored.sort((a,b) => activePapers(b).length-activePapers(a).length || ranked(a,b));
    return authored[0] || graph.papers.get(active.values().next().value);
  }

  function show() {
    if (!graph || !panel.open) return;
    const count = active.size;
    const mapped = [...active].filter((entry) => (graph.papers.get(entry)?.people || [])
      .some(({affs}) => affs.length)).length;
    const complete = [...active].filter((entry) => entry.contributorCoverage === "complete" &&
      (graph.papers.get(entry)?.people || []).some(({affs}) => affs.length)).length;
    search.disabled = !count;
    state.textContent = count ? count+" papers in view; "+mapped+
      " with author-level affiliation evidence ("+complete+" marked complete). Byline or affiliation coverage can be partial."
      : "No papers match the current literature filters.";
    let selected = graph.entities.get(focus);
    if (!selected || !visible(selected)) selected = chooseDefault();
    zoomIn.parentElement.hidden = !selected;
    svg.toggleAttribute("hidden",!selected);
    if (!selected) { layer.replaceChildren(); detail.replaceChildren(); caption.textContent = ""; focus = ""; return; }
    focus = selected.key;
    const neighbors = getNeighbors(selected);
    draw(selected,neighbors);
    renderDetail(selected,neighbors);
  }

  function scrollPan(e) {
    if (!pan || e.pointerId !== pan.id) return;
    const ratio = svg.getScreenCTM()?.a || 1;
    view.x -= (e.clientX-pan.x)/ratio;
    view.y -= (e.clientY-pan.y)/ratio;
    const limitX = bounds.w*.75, limitY = bounds.h*.75;
    view.x = Math.max(-limitX,Math.min(limitX,view.x));
    view.y = Math.max(-limitY,Math.min(limitY,view.y));
    pan.x=e.clientX; pan.y=e.clientY;
    updateView();
  }

  panel.addEventListener("toggle",show);
  const revealFromLink = () => { if (window.location.hash === "#targetNetwork") panel.open = true; };
  window.addEventListener("hashchange",revealFromLink);
  revealFromLink();
  document.addEventListener("target-sequencing:unavailable",() => { state.textContent = "The literature data could not be loaded."; });
  search.addEventListener("input",updateMatches);
  search.addEventListener("keydown",(e) => {
    if (e.key === "Enter") { e.preventDefault(); matches.querySelector("button")?.click(); }
    if (e.key === "Escape") { search.value = ""; updateMatches(); }
  });
  zoomIn.addEventListener("click",() => changeZoom(.8));
  zoomOut.addEventListener("click",() => changeZoom(1.25));
  reset.addEventListener("click",resetView);
  compact.addEventListener("change",show);
  svg.addEventListener("pointerdown",(e) => {
    if (!view || e.button !== 0 || e.target.closest(".network-node")) return;
    pan = {id:e.pointerId,x:e.clientX,y:e.clientY};
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener("pointermove",scrollPan);
  for (const event of ["pointerup","pointercancel","lostpointercapture"])
    svg.addEventListener(event,() => { pan = null; });
  document.addEventListener("target-sequencing:papers",({detail: payload}) => {
    if (corpus !== payload.entries) { corpus = payload.entries; graph = build(corpus); }
    active = new Set(payload.selected);
    if (!initialized) { initialized = true; state.textContent = "Open the network to start exploring."; }
    updateMatches();
    show();
  });
})();
