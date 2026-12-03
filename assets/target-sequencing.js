(() => {
  "use strict";

  const list = document.getElementById("targetList");
  const count = document.getElementById("targetCount");
  const loading = document.getElementById("targetLoading");
  const search = document.getElementById("targetSearch");
  const yearSelect = document.getElementById("targetYear");
  const typeSelect = document.getElementById("targetType");
  const controls = [search, yearSelect, typeSelect];
  const allowedTypes = new Set(["Journal article", "Preprint"]);
  const dateFormat = new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeZone: "UTC"
  });

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function publicUrl(value) {
    if (typeof value !== "string" || !value) return "";
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
    } catch {
      return "";
    }
  }

  function stringValue(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function textValue(value) {
    return Array.isArray(value)
      ? value.map(stringValue).filter(Boolean).join(", ")
      : stringValue(value);
  }

  function normalize(data) {
    if (!data || !Array.isArray(data.entries)) throw Error("Missing entries array");
    const entries = data.entries.map((row) => {
      if (!row || typeof row !== "object") throw Error("Invalid entry");
      const date = stringValue(row.date);
      const parsed = new Date(date + "T00:00:00Z");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.valueOf()) ||
          parsed.toISOString().slice(0, 10) !== date) throw Error("Invalid date");
      const doi = stringValue(row.doi);
      const doiUrl = /^10\.\d{4,9}\/\S+$/.test(doi) ? "https://doi.org/" + doi : "";
      const entry = {
        title: stringValue(row.title),
        authors: textValue(row.authors),
        group: textValue(row.group),
        date,
        parsed,
        year: date.slice(0, 4),
        doi,
        url: publicUrl(row.url) || doiUrl,
        status: stringValue(row.status),
        summary: stringValue(row.summary),
        tags: Array.isArray(row.tags) ? row.tags.map(stringValue).filter(Boolean) : [],
        contributors: Array.isArray(row.contributors) ? row.contributors : [],
        contributorCoverage: stringValue(row.contributorCoverage),
        contributorSource: publicUrl(row.contributorSource)
      };
      if (!entry.title || !entry.authors || !entry.group || !entry.url ||
          !allowedTypes.has(entry.status) || !entry.summary) throw Error("Incomplete entry");
      entry.haystack = [
        entry.title, entry.authors, entry.group, entry.date, entry.doi, entry.status,
        entry.summary, ...entry.tags
      ].join(" ").toLowerCase();
      return entry;
    });
    return entries.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  }

  function render(entry) {
    const card = node("li", "", "publication-card");
    const heading = node("h2", "", "target-title");
    const title = node("a", entry.title, "publication-title");
    title.href = entry.url;
    heading.append(title);
    const time = node("time", dateFormat.format(entry.parsed));
    time.dateTime = entry.date;
    const dateMeta = node("p", "", "publication-meta");
    dateMeta.append(time, " · " + entry.status);
    card.append(
      heading,
      node("p", entry.authors, "publication-meta"),
      node("p", "Research group / affiliation: " + entry.group, "publication-meta"),
      dateMeta,
      node("p", entry.summary, "target-summary")
    );
    if (entry.tags.length) {
      const tags = node("ul", "", "tag-list");
      entry.tags.forEach((tag) => tags.append(node("li", tag)));
      card.append(tags);
    }
    if (entry.doi) card.append(node("p", "DOI: " + entry.doi, "publication-meta"));
    return card;
  }

  function options(select, values) {
    values.forEach((value) => {
      const option = node("option", value);
      option.value = value;
      select.append(option);
    });
  }

  async function init() {
    if (!list || !count || !loading || controls.some((control) => !control)) return;
    loading.hidden = false;
    try {
      const response = await fetch("/data/target-sequencing.json", { cache: "no-cache" });
      if (!response.ok) throw Error("Literature data could not be loaded");
      const entries = normalize(await response.json());
      options(yearSelect, [...new Set(entries.map((entry) => entry.year))]);
      options(typeSelect, [...new Set(entries.map((entry) => entry.status))].sort());

      function update() {
        const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
        const selected = entries.filter((entry) => terms.every((term) => entry.haystack.includes(term)) &&
          (!yearSelect.value || entry.year === yearSelect.value) &&
          (!typeSelect.value || entry.status === typeSelect.value));
        list.replaceChildren(...selected.map(render));
        document.dispatchEvent(new CustomEvent("target-sequencing:papers", { detail: { entries, selected } }));
        count.textContent = selected.length
          ? selected.length + (selected.length === 1 ? " paper" : " papers")
          : entries.length ? "No papers match these filters." : "No papers are listed yet.";
      }

      controls.forEach((control) => {
        control.disabled = false;
        control.addEventListener(control === search ? "input" : "change", update);
      });
      update();
    } catch (error) {
      count.textContent = "The reading list could not load. Please refresh and try again.";
      document.dispatchEvent(new CustomEvent("target-sequencing:unavailable"));
      console.warn(error);
    } finally {
      loading.remove();
    }
  }

  init();
})();
