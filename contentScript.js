// Chef Fito content script.
//
// Injected on demand by background.js each time the toolbar button (or the
// keyboard shortcut) is used, and toggles the overlay. Each injection takes
// over from the previous one (keeping ticked items), so a reloaded or updated
// extension always runs its latest code without refreshing the page.
(() => {
  const ROOT_TAG = "chef-fito-root";
  const MIN_SCALE = 0.8;
  const MAX_SCALE = 1.8;
  const SCALE_STEP = 0.1;

  const existing = window.__chefFito;
  const wasOpen = !!document.querySelector(ROOT_TAG);
  let carried = null;
  if (existing) {
    try {
      carried = typeof existing.getState === "function" ? existing.getState() : null;
      existing.close();
    } catch {}
  }
  document.querySelectorAll(ROOT_TAG).forEach((el) => el.remove());

  const state = {
    active: false,
    url: carried?.url ?? null,
    shape: carried?.shape ?? null,
    recipe: null,
    checkedIngredients: new Set(carried?.checkedIngredients || []),
    doneSteps: new Set(carried?.doneSteps || []),
    scale: carried?.scale ?? 1,
    // "light", "dark", or null to follow the system setting.
    theme: carried?.theme ?? null,
    // Servings multiplier for this recipe, and "original", "metric" or "us".
    factor: carried?.factor ?? 1,
    units: carried?.units ?? "original",
    keepAwake: carried?.keepAwake ?? false,
    // Cooking mode: one step at a time.
    cooking: false,
    cookStep: 0,
    cook: null,
    timer: null,
    audio: null,
    wakeLock: null,
    previousFocus: null,
    previousHtmlOverflow: "",
    previousBodyOverflow: "",
    root: null,
    shadow: null,
    chefTimer: null
  };

  /* ------------------------------------------------------------------ */
  /* Text helpers                                                        */
  /* ------------------------------------------------------------------ */

  const parser = new DOMParser();

  // Decode entities and strip tags from a string that may contain HTML.
  // DOMParser documents are inert: no scripts run and no images load.
  function cleanText(value) {
    if (value == null) return "";
    let text = String(value);
    // Some sites double-encode entities (e.g. "&amp;#39;"), so decode twice.
    for (let i = 0; i < 2 && /[&<]/.test(text); i++) {
      text = parser.parseFromString(text, "text/html").body.textContent || "";
    }
    return text.replace(/\s+/g, " ").trim();
  }

  // Like cleanText, but keeps paragraph / list-item / <br> boundaries as
  // separate lines so a single HTML blob becomes multiple steps.
  function splitIntoLines(value) {
    const withBreaks = String(value).replace(/<\s*(br|\/p|\/li|\/div)\b[^>]*>/gi, "\n");
    return withBreaks
      .split(/\r?\n+/)
      .map(cleanText)
      .filter(Boolean);
  }

  function textOf(el) {
    return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  }

  // Remove leading "1.", "2)", "Step 3:" since steps are numbered by the UI.
  function stripStepNumber(text) {
    return text.replace(/^\s*(?:step\s*)?\d+\s*[.):-]\s+/i, "").trim();
  }

  function resolveUrl(url) {
    if (!url || typeof url !== "string") return null;
    try {
      const resolved = new URL(url.trim(), location.href);
      if (resolved.protocol === "https:" || resolved.protocol === "http:") return resolved.href;
      if (resolved.protocol === "data:" && /^data:image\//i.test(url.trim())) return resolved.href;
    } catch {}
    return null;
  }

  function uniq(list) {
    return Array.from(new Set(list));
  }

  // Recipes often need the same ingredient twice ("100 g sugar" for the
  // sponge and again for the icing), so repeats are kept. The one exception
  // is a list that is entirely printed twice, which some sites do.
  function undoubledList(list) {
    const half = list.length / 2;
    if (Number.isInteger(half) && half > 0 && list.slice(0, half).every((v, i) => v === list[half + i])) {
      return list.slice(0, half);
    }
    return list;
  }

  /* ------------------------------------------------------------------ */
  /* Extraction: Schema.org JSON-LD                                      */
  /* ------------------------------------------------------------------ */

  // Section headings, most specific first (EN / PT / ES / FR / IT / DE / JA).
  const INGREDIENT_TERMS = [
    "ingredients",
    "ingredientes",
    "ingrédients",
    "ingredienti",
    "zutaten",
    "材料",
    "ingredient",
    "ingrediente"
  ];
  const STEP_TERMS = [
    "modo de preparo",
    "modo de preparação",
    "como fazer",
    "como preparar",
    "instructions",
    "instruções",
    "directions",
    "method",
    "preparation",
    "preparação",
    "preparación",
    "preparo",
    "procedimiento",
    "procedure",
    "pasos",
    "steps",
    // FR / IT / DE / JA. "Procedimento" comes before "preparazione" because
    // Italian pages often label the prep time "Preparazione".
    "préparation",
    "étapes",
    "procedimento",
    "preparazione",
    "zubereitung",
    "anleitung",
    "作り方",
    "手順"
  ];

  function extractRecipe() {
    return trySchemaOrgRecipe() || tryMicrodataRecipe() || extractWithHeuristics();
  }

  function singleGroup(items) {
    return items.length ? [{ name: null, items }] : [];
  }

  function isRecipeType(type) {
    const types = Array.isArray(type) ? type : [type];
    return types.some((t) => typeof t === "string" && /(^|[:/])Recipe$/i.test(t));
  }

  // Walk any JSON-LD shape (arrays, @graph, mainEntity, nested objects)
  // and return the first Recipe node.
  function findRecipeNode(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 8) return null;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = findRecipeNode(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (isRecipeType(value["@type"])) return value;
    for (const key of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) {
      const found = findRecipeNode(value[key], depth + 1);
      if (found) return found;
    }
    return null;
  }

  function trySchemaOrgRecipe() {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
      let json;
      try {
        json = JSON.parse(script.textContent || "null");
      } catch {
        continue;
      }
      const node = findRecipeNode(json);
      if (!node) continue;

      const ingredients = undoubledList(
        []
          .concat(node.recipeIngredient || node.ingredients || [])
          .map((i) => cleanText(typeof i === "string" ? i : i && (i.text || i.name)))
          .filter(Boolean)
      );
      const stepGroups = parseInstructions(node.recipeInstructions);

      // Some pages ship a Recipe node with no usable content; keep looking.
      if (!ingredients.length && !stepGroups.length) continue;

      return {
        title: cleanText(node.name) || pageTitle(),
        ingredientGroups: singleGroup(ingredients),
        stepGroups,
        image: imageFromSchema(node.image) || findMainImageFallback(),
        meta: extractMetaFromSchema(node)
      };
    }
    return null;
  }

  // Returns [{ name: string|null, steps: string[] }]. Handles plain strings,
  // HTML strings, HowToStep, HowToSection (with nested itemListElement) and
  // arbitrarily nested arrays.
  function parseInstructions(instructions) {
    const groups = [];
    let current = { name: null, steps: [] };

    const pushStep = (text) => {
      const cleaned = stripStepNumber(cleanText(text));
      if (cleaned) current.steps.push(cleaned);
    };

    const flush = () => {
      if (current.steps.length) groups.push(current);
      current = { name: null, steps: [] };
    };

    const walk = (item) => {
      if (!item) return;
      if (typeof item === "string") {
        splitIntoLines(item).forEach(pushStep);
        return;
      }
      if (Array.isArray(item)) {
        item.forEach(walk);
        return;
      }
      if (typeof item !== "object") return;

      const types = [].concat(item["@type"] || []);
      const isSection =
        types.includes("HowToSection") ||
        (!types.includes("HowToStep") && Array.isArray(item.itemListElement) && typeof item.text !== "string");

      if (isSection) {
        flush();
        current.name = cleanText(item.name) || null;
        walk(item.itemListElement);
        flush();
        return;
      }

      // A HowToStep may hold its text in nested HowToDirection items
      // (tips alongside them are not steps).
      if (typeof item.text !== "string" && item.itemListElement) {
        walk([].concat(item.itemListElement).filter((x) => ![].concat(x?.["@type"] || []).includes("HowToTip")));
        return;
      }

      const text = item.text || item.description || item.name;
      if (typeof text === "string") {
        // A HowToStep's text may itself contain several HTML paragraphs.
        splitIntoLines(text).forEach(pushStep);
      }
    };

    walk(instructions);
    flush();
    return groups;
  }

  function imageFromSchema(image) {
    if (!image) return null;
    if (typeof image === "string") return resolveUrl(image);
    if (Array.isArray(image)) {
      for (const candidate of image) {
        const url = imageFromSchema(candidate);
        if (url) return url;
      }
      return null;
    }
    if (typeof image === "object") {
      return resolveUrl(image.url) || resolveUrl(image.contentUrl) || null;
    }
    return null;
  }

  function extractMetaFromSchema(node) {
    return {
      servings: formatYield(node.recipeYield ?? node.yield),
      prepTime: formatDuration(node.prepTime),
      cookTime: formatDuration(node.cookTime),
      totalTime: formatDuration(node.totalTime)
    };
  }

  function formatYield(value) {
    if (value == null || value === "") return "";
    const values = (Array.isArray(value) ? value : [value]).map((v) => cleanText(v)).filter(Boolean);
    if (!values.length) return "";
    // Prefer a descriptive value ("4 servings") over a bare number ("4").
    return values.find((v) => /[a-z]/i.test(v)) || values[0];
  }

  // ISO 8601 durations like "PT1H30M", "P0DT0H45M", "PT90M", and the full
  // "P0Y0M0DT1H30M0.000S" form some sites write (months as 30 days).
  function formatDuration(value) {
    if (!value) return "";
    const str = String(value).trim();
    const n = "(\\d+(?:[.,]\\d+)?)";
    const match = str.match(
      new RegExp(`^P(?:${n}Y)?(?:${n}M)?(?:${n}W)?(?:${n}D)?(?:T(?:${n}H)?(?:${n}M)?(?:${n}S)?)?$`, "i")
    );
    if (!match) return cleanText(str);

    const [y, mo, w, d, h, m, s] = match.slice(1).map((v) => Number((v || "0").replace(",", ".")));
    const totalMinutes = Math.round((y * 365 + mo * 30 + w * 7 + d) * 1440 + h * 60 + m + s / 60);
    if (!totalMinutes) return "";

    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const mins = totalMinutes % 60;
    const parts = [];
    if (days) parts.push(`${days} day${days > 1 ? "s" : ""}`);
    if (hours) parts.push(`${hours} hr${hours > 1 ? "s" : ""}`);
    if (mins) parts.push(`${mins} min`);
    return parts.join(" ");
  }

  /* ------------------------------------------------------------------ */
  /* Extraction: microdata (itemprop attributes in the HTML)             */
  /* ------------------------------------------------------------------ */

  const INGREDIENT_SELECTOR = "[itemprop='recipeIngredient'], [itemprop='ingredients']";
  const STEP_SELECTOR = "[itemprop='recipeInstructions']";

  function recipeScope() {
    return document.querySelector("[itemscope][itemtype*='schema.org/Recipe']");
  }

  // A property that belongs to the Recipe itself, not to a nested item
  // (e.g. the author's or the video's "name").
  function ownProp(scope, prop) {
    if (!scope) return null;
    return (
      Array.from(scope.querySelectorAll(`[itemprop='${prop}']`)).find(
        (el) => el.parentElement && el.parentElement.closest("[itemscope]") === scope
      ) || null
    );
  }

  function propValue(el) {
    if (!el) return "";
    return cleanText(el.getAttribute("content")) || textOf(el);
  }

  // e.g. <span itemprop="recipeYield" content="5"><b>5</b> pessoas</span>:
  // formatYield prefers the descriptive "5 pessoas".
  function yieldValues() {
    const el = document.querySelector("[itemprop='recipeYield'], [itemprop='yield']");
    return el ? [textOf(el), el.getAttribute("content")] : "";
  }

  function tryMicrodataRecipe() {
    const ingredientGroups = groupBySubheading(INGREDIENT_SELECTOR, (el) => {
      const lis = el.querySelectorAll("li");
      return lis.length ? Array.from(lis).map(textOf) : [propValue(el)];
    });
    let stepGroups = groupBySubheading(STEP_SELECTOR, stepTextsFrom).map((g) => ({
      name: g.name,
      steps: g.items
    }));
    if (!ingredientGroups.length && !stepGroups.length) return null;

    if (!stepGroups.length) {
      const steps = extractStepsFallback();
      stepGroups = steps.length ? [{ name: null, steps }] : [];
    }
    const ingredients = ingredientGroups.length ? ingredientGroups : singleGroup(extractIngredientsFallback());

    return {
      title: pageTitle(),
      ingredientGroups: ingredients,
      stepGroups,
      image: microdataImage() || findMainImageFallback(),
      meta: extractMetaFallback()
    };
  }

  function isGenericHeading(text) {
    const t = text.toLowerCase().replace(/[:\s]+$/, "");
    return INGREDIENT_TERMS.includes(t) || STEP_TERMS.includes(t);
  }

  // Collect the elements matching `selector` in document order, grouped
  // under the nearest preceding sub-heading. This keeps pages that bundle
  // several recipes (a main dish plus its sides) apart, and doesn't drop an
  // ingredient that appears in more than one of them.
  function groupBySubheading(selector, toTexts) {
    const groups = [];
    let name = null;
    let current = null;

    for (const el of document.querySelectorAll(`h2, h3, h4, ${selector}`)) {
      if (!el.matches(selector)) {
        if (el.closest("nav, footer, aside, [role='navigation']")) continue;
        const text = textOf(el);
        if (text && text.length < 80 && !isGenericHeading(text)) {
          name = text;
          current = null;
        }
        continue;
      }
      // Both a container and its items may be marked up; use the outermost.
      if (el.parentElement && el.parentElement.closest(selector)) continue;

      const texts = toTexts(el).filter(Boolean);
      if (!texts.length) continue;
      if (!current) {
        current = { name, items: [] };
        groups.push(current);
      }
      current.items.push(...texts);
    }

    for (const group of groups) group.items = uniq(group.items);
    // A lone group's heading is usually just the recipe title.
    if (groups.length === 1) groups[0].name = null;
    return groups;
  }

  // Text of one step, skipping a leading element that only holds the step
  // number (e.g. <span class="index">1</span>).
  function stepTextOf(el) {
    let text = textOf(el);
    const first = el.firstElementChild;
    const firstText = first ? textOf(first) : "";
    if (/^\d+[.)]?$/.test(firstText) && text.startsWith(firstText)) {
      text = text.slice(firstText.length);
    }
    return text.trim();
  }

  function stepTextsFrom(el) {
    const parts = Array.from(el.querySelectorAll("li, p")).filter((p) => !p.querySelector("li, p"));
    let lines;
    if (parts.length) {
      lines = parts.map(stepTextOf);
    } else {
      const split = (el.innerText || el.textContent || "").split(/\r?\n+/);
      lines = split.filter((l) => l.trim()).length > 1 ? split : [stepTextOf(el)];
    }
    return lines
      .map((t) => stripStepNumber(t.replace(/\s+/g, " ").trim()))
      .filter((t) => t && !/^\d+[.)]?$/.test(t));
  }

  function microdataImage() {
    const el = ownProp(recipeScope(), "image");
    if (!el) return null;
    if (el instanceof HTMLImageElement) return imageSource(el);
    const direct = resolveUrl(el.getAttribute("content")) || resolveUrl(el.getAttribute("href"));
    if (direct) return direct;
    // <span itemprop="image" itemscope itemtype="ImageObject"><meta itemprop="url" …>
    const inner = el.querySelector("[itemprop='url'], [itemprop='contentUrl'], img");
    if (inner) {
      return inner instanceof HTMLImageElement
        ? imageSource(inner)
        : resolveUrl(inner.getAttribute("content") || inner.getAttribute("href"));
    }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Extraction: heuristics fallback                                     */
  /* ------------------------------------------------------------------ */

  function pageTitle() {
    const h1 = document.querySelector("h1");
    return (
      propValue(ownProp(recipeScope(), "name")) ||
      (h1 && textOf(h1)) ||
      cleanText(document.querySelector("meta[property='og:title']")?.content) ||
      document.title ||
      "Recipe"
    );
  }

  function extractWithHeuristics() {
    const steps = extractStepsFallback();
    return {
      title: pageTitle(),
      ingredientGroups: singleGroup(extractIngredientsFallback()),
      stepGroups: steps.length ? [{ name: null, steps }] : [],
      image: findMainImageFallback(),
      meta: extractMetaFallback()
    };
  }

  function listItems(list, minLength = 1) {
    return Array.from(list.querySelectorAll("li"))
      .map(textOf)
      .filter((t) => t.length >= minLength);
  }

  function extractIngredientsFallback() {
    let items;

    // Heading-based heuristic
    const heading = findHeadingLike(INGREDIENT_TERMS);
    if (heading) {
      items = collectListAfterHeading(heading, { prefer: "ul", minLength: 2 });
      if (items.length) return uniq(items);
    }

    // Class-based selectors
    const selectors = [
      "[class*='ingredient'] li",
      "[class*='ingrediente'] li",
      ".recipe-ingredients li",
      "[data-testid*='ingredient'] li"
    ];
    for (const sel of selectors) {
      items = Array.from(document.querySelectorAll(sel))
        .map(textOf)
        .filter((t) => t.length > 2);
      if (items.length) return uniq(items);
    }

    // Last resort: the longest <ul> in the main content area
    const root = document.querySelector("main, [role='main'], article, .content, #content") || document.body;
    let best = [];
    for (const ul of root.querySelectorAll("ul")) {
      if (ul.closest("nav, footer, header, aside, [role='navigation']")) continue;
      const lis = Array.from(ul.querySelectorAll(":scope > li"))
        .map(textOf)
        .filter((t) => t.length > 3 && t.length < 300);
      if (lis.length >= 2 && lis.length > best.length) best = lis;
    }
    return uniq(best);
  }

  function extractStepsFallback() {
    const finish = (list) => uniq(list.map(stripStepNumber).filter(Boolean));

    let steps;

    // Heading-based heuristic
    const heading = findHeadingLike(STEP_TERMS);
    if (heading) {
      steps = collectListAfterHeading(heading, { prefer: "ol", minLength: 16, includeParagraphs: true });
      if (steps.length) return finish(steps);
    }

    // Class-based selectors
    const selectors = [
      "[class*='instruction'] li",
      "[class*='instruction'] p",
      "[class*='direction'] li",
      "[class*='preparo'] li",
      "[class*='method'] li",
      "[class*='pasos'] li",
      "[class*='step'] li",
      "[data-testid*='instruction'] li"
    ];
    for (const sel of selectors) {
      steps = Array.from(document.querySelectorAll(sel))
        .map(textOf)
        .filter((t) => t.length > 15);
      if (steps.length) return finish(steps);
    }

    // Numbered lines inside one block ("1. Do this.\n2. Do that.")
    for (const block of document.querySelectorAll("p, div[class*='content'], div[class*='recipe'], section, article")) {
      const text = (block.innerText || "").trim();
      if (text.length < 80) continue;
      const parts = text
        .split(/\n\s*\d+[.)]\s+/)
        .map((p) => p.replace(/\s+/g, " ").trim())
        .filter((p) => p.length > 20);
      if (parts.length >= 2) return finish(parts);
    }

    // Last resort: the longest <ol> on the page
    let best = [];
    for (const ol of document.querySelectorAll("ol")) {
      if (ol.closest("nav, footer, header, aside")) continue;
      const lis = Array.from(ol.querySelectorAll(":scope > li"))
        .map(textOf)
        .filter((t) => t.length > 20);
      if (lis.length >= 2 && lis.length > best.length) best = lis;
    }
    return finish(best);
  }

  // Find the first heading-like element whose text is (or starts with) one
  // of the terms. Terms are tried in order, so put the most specific first.
  function findHeadingLike(terms) {
    const candidates = Array.from(
      document.querySelectorAll("h1, h2, h3, h4, h5, h6, strong, b, .section-title, .heading, [class*='title'], [class*='heading']")
    ).filter((el) => {
      if (el.closest("nav, footer, header, aside, [role='navigation']")) return false;
      const text = textOf(el);
      return text.length > 0 && text.length < 60;
    });

    for (const term of terms) {
      const found = candidates.find((el) => {
        const text = textOf(el).toLowerCase().replace(/[:\s]+$/, "");
        return text === term || text.startsWith(term + " ") || text.startsWith(term + ":");
      });
      if (found) return found;
    }
    // Looser pass: term appears anywhere in a short heading.
    for (const term of terms) {
      const found = candidates.find((el) => textOf(el).toLowerCase().includes(term));
      if (found) return found;
    }
    return null;
  }

  // Collect list items that follow a heading: in its next siblings, then in
  // the closest section-like container (only lists below the heading).
  function collectListAfterHeading(heading, { prefer, minLength, includeParagraphs = false }) {
    // If the heading is wrapped (e.g. <div><h2>…</h2></div>), walk from the wrapper.
    let anchor = heading;
    while (!anchor.nextElementSibling && anchor.parentElement && anchor.parentElement !== document.body) {
      anchor = anchor.parentElement;
    }

    const paragraphs = [];
    let cur = anchor.nextElementSibling;
    for (let seen = 0; cur && seen < 20; seen++, cur = cur.nextElementSibling) {
      if (/^H[1-3]$/.test(cur.tagName) && paragraphs.length) break;
      const list = cur.matches("ul, ol") ? cur : cur.querySelector(prefer) || cur.querySelector("ul, ol");
      if (list) {
        const items = listItems(list, minLength);
        if (items.length) return items;
      }
      if (includeParagraphs && cur.matches("p")) {
        const text = textOf(cur);
        if (text.length >= minLength) paragraphs.push(text);
      }
    }
    if (paragraphs.length >= 2) return paragraphs;

    const container = heading.closest("section, article, div[class]");
    if (!container) return [];
    let best = [];
    for (const list of container.querySelectorAll("ul, ol")) {
      if (list.contains(heading)) continue;
      // Only lists that come after the heading in document order.
      if (!(heading.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      const items = Array.from(list.querySelectorAll(":scope > li"))
        .map(textOf)
        .filter((t) => t.length >= minLength);
      const bonus = list.tagName.toLowerCase() === prefer ? 0.5 : 0;
      if (items.length >= 2 && items.length + bonus > best.length) best = items;
    }
    return best;
  }

  function imageSource(img) {
    return (
      resolveUrl(img.currentSrc) ||
      resolveUrl(img.getAttribute("data-src")) ||
      resolveUrl(img.getAttribute("data-lazy-src")) ||
      resolveUrl(img.src)
    );
  }

  function findMainImageFallback() {
    const explicit = document.querySelector(
      "[itemprop='image'] img, img[itemprop='image'], .recipe-image img, .recipe-hero img"
    );
    if (explicit) {
      const src = imageSource(explicit);
      if (src && !src.startsWith("data:")) return src;
    }
    const metaImage = document.querySelector("[itemprop='image'][content], meta[property='og:image']");
    if (metaImage) {
      const src = resolveUrl(metaImage.getAttribute("content"));
      if (src) return src;
    }

    // Heuristic: biggest image near the top of the page
    let best = null;
    let bestScore = 0;
    for (const img of document.images) {
      const src = imageSource(img);
      if (!src || src.startsWith("data:")) continue;
      const rect = img.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area < 10_000) continue;
      const topWeight = Math.max(0, 1 - (rect.top + window.scrollY) / (window.innerHeight * 2));
      const score = area * (0.5 + topWeight);
      if (score > bestScore) {
        bestScore = score;
        best = src;
      }
    }
    return best;
  }

  function extractMetaFallback() {
    const read = (prop) => {
      const el = document.querySelector(`[itemprop='${prop}']`);
      if (!el) return "";
      return el.getAttribute("content") || el.getAttribute("datetime") || textOf(el);
    };
    return {
      servings: formatYield(yieldValues()),
      prepTime: formatDuration(read("prepTime")),
      cookTime: formatDuration(read("cookTime")),
      totalTime: formatDuration(read("totalTime"))
    };
  }

  /* ------------------------------------------------------------------ */
  /* Preferences                                                         */
  /* ------------------------------------------------------------------ */

  // chrome.storage throws if the extension was reloaded since injection;
  // preferences are a convenience, so failures are ignored.
  function loadPrefs() {
    try {
      chrome.storage.local.get(["scale", "theme", "units", "keepAwake"], (data) => {
        if (chrome.runtime.lastError || !state.active) return;
        if (typeof data?.scale === "number") applyScale(data.scale, false);
        if (data?.theme === "light" || data?.theme === "dark") applyTheme(data.theme, false);
        if (UNIT_LABELS[data?.units]) setUnits(data.units, false);
        if (canKeepAwake && typeof data?.keepAwake === "boolean") setKeepAwake(data.keepAwake, false);
      });
    } catch {}
  }

  function savePref(key, value) {
    try {
      chrome.storage.local.set({ [key]: value });
    } catch {}
  }

  function applyScale(scale, persist = true) {
    state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(scale * 10) / 10));
    if (state.root) state.root.style.setProperty("--cf-scale", String(state.scale));
    if (state.shadow) {
      state.shadow.querySelector("[data-action='smaller']").disabled = state.scale <= MIN_SCALE;
      state.shadow.querySelector("[data-action='larger']").disabled = state.scale >= MAX_SCALE;
      state.shadow.querySelector("[data-scale-value]").textContent = `${Math.round(state.scale * 100)}%`;
    }
    if (persist) savePref("scale", state.scale);
  }

  function currentTheme() {
    if (state.theme) return state.theme;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyTheme(theme, persist = true) {
    if (theme) state.theme = theme;
    const resolved = currentTheme();
    if (state.root) state.root.dataset.theme = resolved;
    if (state.shadow) {
      state.shadow.querySelectorAll("[data-theme-option]").forEach((btn) => {
        btn.setAttribute("aria-checked", String(btn.dataset.themeOption === resolved));
      });
    }
    if (persist) savePref("theme", state.theme);
  }

  /* ------------------------------------------------------------------ */
  /* Quantities: scaling servings and converting units                   */
  /* ------------------------------------------------------------------ */

  const FRACTIONS = { "¼": 1 / 4, "½": 1 / 2, "¾": 3 / 4, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 1 / 8, "⅜": 3 / 8, "⅝": 5 / 8, "⅞": 7 / 8 };
  const FRAC = "[¼½¾⅓⅔⅛⅜⅝⅞]";
  const NUM = `(?:\\d+\\s+\\d+[/⁄]\\d+|\\d+\\s*${FRAC}|\\d+[/⁄]\\d+|${FRAC}|\\d+(?:[.,]\\d+)?)`;

  // Every unit Chef Fito understands. `base` converts to grams, millilitres
  // or centimetres; "neutral" units (spoons) are used everywhere and stay
  // as they are.
  const UNITS = {
    g: { kind: "mass", system: "metric", base: 1, words: "g|gr|grams?|grammes?|gramos?|gramas?|grammi|gramm" },
    kg: { kind: "mass", system: "metric", base: 1000, words: "kg|kgs|kilos?|kilograms?|kilogrammes?|kilogramos?|kilogrammi" },
    oz: { kind: "mass", system: "us", base: 28.3495, words: "oz|ounces?" },
    lb: { kind: "mass", system: "us", base: 453.592, words: "lbs?|pounds?" },
    ml: { kind: "volume", system: "metric", base: 1, words: "ml|mls|millilit(?:re|er)s?|millilitri|mililitros?" },
    cl: { kind: "volume", system: "metric", base: 10, words: "cl" },
    dl: { kind: "volume", system: "metric", base: 100, words: "dl" },
    l: { kind: "volume", system: "metric", base: 1000, words: "l|lit(?:re|er)s?|litros?|litri" },
    floz: { kind: "volume", system: "us", base: 29.5735, words: "fl\\.?\\s?oz|fluid\\s+ounces?" },
    cup: { kind: "volume", system: "us", base: 240, words: "cups?|xícaras?|tazas?" },
    pint: { kind: "volume", system: "us", base: 473.176, words: "pints?|pt" },
    quart: { kind: "volume", system: "us", base: 946.353, words: "quarts?|qt" },
    tbsp: { kind: "volume", system: "neutral", words: "tbsps?|tablespoons?" },
    tsp: { kind: "volume", system: "neutral", words: "tsps?|teaspoons?" },
    mm: { kind: "length", system: "metric", base: 0.1, words: "mm" },
    cm: { kind: "length", system: "metric", base: 1, words: "cm|centimet(?:re|er)s?" },
    inch: { kind: "length", system: "us", base: 2.54, words: "inch(?:es)?|in\\." },
    c: { kind: "temp", system: "metric", words: "[°º]\\s?C|degrees\\s+(?:C|celsius)|celsius|C" },
    f: { kind: "temp", system: "us", words: "[°º]\\s?F|degrees\\s+(?:F|fahrenheit)|fahrenheit|F" }
  };

  const UNIT_ALT = Object.entries(UNITS)
    .map(([key, unit]) => `(?<u_${key}>${unit.words})`)
    .join("|");

  // A quantity: a number or range, optionally followed by a unit ("9-inch"
  // too). It must not sit inside a Latin word ("E120") or be the second half
  // of a fraction, but may follow Japanese ("大さじ2") or a slash ("180C/160C").
  const QTY_RE = new RegExp(
    `(?<![\\p{Script=Latin}\\d.,⁄])(?<!\\d[/⁄])(${NUM})(?:(\\s*(?:-|–|—|to|a)\\s*)(${NUM}))?(?:(\\s*-?\\s*)(${UNIT_ALT})(?![\\p{L}\\p{N}]))?`,
    "giu"
  );

  function parseNumber(str) {
    let m;
    const style = /[/⁄]/.test(str) || /[¼½¾⅓⅔⅛⅜⅝⅞]/.test(str) ? "fraction" : /,/.test(str) ? "comma" : "decimal";
    let value;
    if ((m = str.match(/^(\d+)\s+(\d+)[/⁄](\d+)$/))) value = +m[1] + m[2] / m[3];
    else if ((m = str.match(/^(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞])$/))) value = +m[1] + FRACTIONS[m[2]];
    else if ((m = str.match(/^(\d+)[/⁄](\d+)$/))) value = m[1] / m[2];
    else if (FRACTIONS[str] != null) value = FRACTIONS[str];
    else if (/^\d{1,3},\d{3}$/.test(str)) return { value: +str.replace(",", ""), style: "decimal" };
    else value = +str.replace(",", ".");
    return { value, style };
  }

  const NICE_FRACTIONS = [
    [0, ""], [1 / 8, "⅛"], [1 / 4, "¼"], [1 / 3, "⅓"], [1 / 2, "½"], [2 / 3, "⅔"], [3 / 4, "¾"], [1, ""]
  ];

  function formatFraction(value, fractions = NICE_FRACTIONS) {
    let whole = Math.floor(value);
    let best = fractions[0];
    for (const f of fractions) if (Math.abs(value - whole - f[0]) < Math.abs(value - whole - best[0])) best = f;
    if (best[0] === 1) {
      whole += 1;
      best = fractions[0];
    }
    if (!whole && !best[1]) return formatDecimal(value, "decimal", 2);
    return `${whole || ""}${best[1]}`;
  }

  function formatDecimal(value, style, digits) {
    const text = String(Number(value.toFixed(digits)));
    return style === "comma" ? text.replace(".", ",") : text;
  }

  // A scaled amount, written the way the recipe wrote it where possible.
  function formatScaled(value, style, unitKey) {
    const metric = unitKey && UNITS[unitKey].system === "metric";
    if (!metric && (style === "fraction" || value < 10) && value % 1) {
      const fraction = formatFraction(value);
      // Only use a fraction when it's close; 0.4 egg is clearer than ⅓.
      if (Math.abs(parseNumber(fraction.replace(/^(\d+)(\D)/, "$1 $2")).value - value) < 0.04) return fraction;
    }
    if (value >= 100) return formatDecimal(Math.round(value), style, 0);
    return formatDecimal(value, style, value >= 10 ? 1 : 2);
  }

  const roundTo = (value, step) => Math.round(value / step) * step;

  // Converts one amount (or both ends of a range) to the other system.
  // Returns [values, unit label], or null when there is nothing to do.
  function convertAmount(values, unitKey, target, style) {
    const unit = UNITS[unitKey];
    if (unit.system === "neutral" || unit.system === target) return null;

    if (unit.kind === "temp") {
      const out = values.map((v) =>
        target === "us"
          ? (f => roundTo(f, f >= 275 ? 25 : 5))((v * 9) / 5 + 32)
          : roundTo(((v - 32) * 5) / 9, 5)
      );
      return [out.map(String), target === "us" ? "°F" : "°C"];
    }

    const base = values.map((v) => v * unit.base);
    const lead = base[0];
    if (target === "metric") {
      if (unit.kind === "length") return [base.map((v) => formatDecimal(roundTo(v, 0.5), style, 1)), "cm"];
      const big = lead >= 1000;
      const label = unit.kind === "mass" ? (big ? "kg" : "g") : big ? "l" : "ml";
      return [
        base.map((v) => {
          if (big) return formatDecimal(v / 1000, style, 2);
          return String(v >= 100 ? roundTo(v, 5) : Math.round(v) || formatDecimal(v, style, 1));
        }),
        label
      ];
    }

    let label, per;
    if (unit.kind === "mass") [label, per] = lead >= 453.592 ? ["lb", 453.592] : ["oz", 28.3495];
    else if (unit.kind === "length") [label, per] = ["in", 2.54];
    else if (lead < 14.787) [label, per] = ["tsp", 4.929];
    else if (lead < 59.15) [label, per] = ["tbsp", 14.787];
    else [label, per] = [lead / 240 === 1 ? "cup" : "cups", 240];
    if (label === "cups" && base.every((v) => v / 240 <= 1)) label = "cup";
    // Inches to the half; cups without eighths, which nobody measures.
    const steps = label === "in" ? NICE_FRACTIONS.filter(([f]) => f % 0.5 === 0) : per === 240 ? NICE_FRACTIONS.filter(([f]) => f !== 1 / 8) : NICE_FRACTIONS;
    return [base.map((v) => (v / per >= 10 ? String(Math.round(v / per)) : formatFraction(v / per, steps))), label];
  }

  // "180ºC/350ºF", "350°F (180°C)", "180C or 350F": the text already gives
  // both scales, so keep only the one for `target` instead of converting
  // each half into the same scale twice.
  const TEMP = "(?<![\\d.,])(\\d{2,3})(\\s?(?:[°º]\\s?|degrees\\s+)?(?:(C|[Cc]elsius)|(F|[Ff]ahrenheit)))(?![\\p{L}\\p{N}])";
  const TEMP_PAIR_RE = new RegExp(`${TEMP}(\\s*(?:/|\\(|,|or)\\s*)${TEMP}(\\))?`, "gu");

  function keepOneTemperature(text, target) {
    return text.replace(TEMP_PAIR_RE, (match, n1, u1, c1, f1, sep, n2, u2, c2, f2, close) => {
      const isC1 = !!c1;
      if (isC1 === !!c2) return match;
      // A "(" needs its ")" to count as a pair.
      if (sep.includes("(") !== !!close) return match;
      const wantC = target === "metric";
      return isC1 === wantC ? n1 + u1 : n2 + u2;
    });
  }

  // A piece of text that is just one amount with a unit ("57 g", "about 2
  // ounces"). Returns its unit, or null.
  const AMOUNT_RE = new RegExp(`^\\s*(?:about\\s+|~\\s*)?${NUM}\\s*-?\\s*(?:${UNIT_ALT})\\s*$`, "iu");

  function amountUnit(str) {
    const m = str.match(AMOUNT_RE);
    if (!m) return null;
    const key = Object.keys(UNITS).find((k) => m.groups[`u_${k}`] != null);
    const unit = UNITS[key];
    return unit.kind === "mass" || unit.kind === "volume" ? unit : null;
  }

  // Recipes often give one amount in both systems: "16 ounces (454 g)",
  // "(6 ounces, 170 g)". Converting both halves writes the same weight twice,
  // so keep only the half already written for `target`.
  function keepOneSystem(text, target) {
    const other = (unit) => unit && unit.system !== "neutral" && unit.system !== target;
    const native = (unit, kind) => unit && unit.system === target && unit.kind === kind;
    // Inside parentheses: "(6 ounces, 170 g)" → "(170 g)".
    text = text.replace(/\(([^()]*[,;][^()]*)\)/g, (match, inner) => {
      const parts = inner.split(/\s*[,;]\s*/);
      const units = parts.map(amountUnit);
      if (units.some((u) => !u)) return match;
      const kept = parts.filter((p, i) => !(other(units[i]) && units.some((u) => native(u, units[i].kind))));
      return kept.length === parts.length ? match : `(${kept.join(", ")})`;
    });
    // An amount and its equivalent: "16 ounces (454 g)" → "454 g".
    const pair = new RegExp(`(?<![\\p{L}\\d.,⁄])(?<main>${NUM}\\s*-?\\s*(?:${UNIT_ALT}))(?![\\p{L}\\p{N}])\\s*\\((?<paren>[^()]*)\\)`, "giu");
    return text.replace(pair, (match, ...args) => {
      const { main, paren } = args[args.length - 1];
      const a = amountUnit(main);
      const b = amountUnit(paren);
      if (!a || !b || a.kind !== b.kind) return match;
      if (other(a) && native(b, a.kind)) return paren.trim().replace(/^(?:about\s+|~\s*)/i, "");
      if (native(a, b.kind) && other(b)) return main;
      return match;
    });
  }

  // Pan sizes: "9-by-5-inch", "15x10x1-inch", "9 x 13 in". Every side is in
  // the last unit, so convert them all.
  const DIMENSIONS_RE = new RegExp(
    `(?<![\\p{L}\\d.,⁄])(${NUM})((?:\\s*(?:[x×]|-?by-?)\\s*${NUM}){1,2})(\\s*-?\\s*)(?:(?<u_inch>${UNITS.inch.words})|(?<u_cm>${UNITS.cm.words}))(?![\\p{L}\\p{N}])`,
    "giu"
  );
  const SIDE_RE = new RegExp(`(\\s*(?:[x×]|-?by-?)\\s*)(${NUM})`, "giu");

  function convertDimensions(text, target) {
    return text.replace(DIMENSIONS_RE, (match, first, rest, gap, ...args) => {
      const groups = args[args.length - 1];
      const unitKey = groups.u_inch != null ? "inch" : "cm";
      const style = parseNumber(first).style;
      const seps = [""];
      const values = [parseNumber(first).value];
      for (const m of rest.matchAll(SIDE_RE)) {
        seps.push(m[1]);
        values.push(parseNumber(m[2]).value);
      }
      if (values.some((v) => !isFinite(v))) return match;
      // "2 x 9-inch pans" is two pans, not a 2-by-9 one: a small whole
      // number well under the other side is a count.
      const [a, b] = values;
      if (values.length === 2 && /^\s*[x×]\s*$/i.test(seps[1]) && Number.isInteger(a) && a <= 4 && a < b / 2) return match;
      const converted = convertAmount(values, unitKey, target, style);
      if (!converted) return match;
      const [out, label] = converted;
      const joiner = gap.includes("-") ? "-" : " ";
      return CHANGED + out.map((v, i) => seps[i] + v).join("") + joiner + label;
    });
  }

  // Marks a number the transform rewrote, so the "a" or "an" before it can
  // be fixed afterwards ("an 8-inch" → "a 20.5-cm"). Removed before return.
  const CHANGED = "\u0001";
  const ARTICLE_RE = new RegExp(`\\b([Aa])(n?)(\\s+)${CHANGED}(\\d+)`, "g");

  // English says "an" before 8, 11, 18, 80–89, 800…: numbers read aloud
  // starting with a vowel sound.
  function fixArticles(text) {
    return text
      .replace(ARTICLE_RE, (match, a, n, space, digits) => {
        const vowel = digits.startsWith("8") || digits === "11" || digits === "18";
        return `${a}${vowel ? "n" : ""}${space}${digits}`;
      })
      .replaceAll(CHANGED, "");
  }

  // "1 (14 oz) can", "1 package (8 ounces)": the parentheses give the size of
  // each can, which doesn't change with the servings.
  const PACKAGE_RE =
    /(?:^|[^\p{L}\d])(?:\d|[¼½¾⅓⅔⅛⅜⅝⅞])\s*(?:(?:cans?|tins?|packages?|pkgs?\.?|packets?|containers?|jars?|bags?|box(?:es)?|cartons?|bottles?|envelopes?|blocks?|tubs?|sachets?)\s*)?$/iu;

  // Scales and/or converts every quantity in a line of text. `scale` is
  // false for method steps: their numbers are times and temperatures.
  function transformQuantities(text, { factor = 1, units = "original", scale = true } = {}) {
    if (factor === 1 && units === "original") return text;
    if (units !== "original") {
      text = keepOneTemperature(text, units);
      text = keepOneSystem(text, units);
      text = convertDimensions(text, units);
    }
    text = text.replace(QTY_RE, (match, n1, sep, n2, gap, unitText, ...rest) => {
      const offset = rest.find((x) => typeof x === "number");
      const groups = rest[rest.length - 1];
      let unitKey = unitText ? Object.keys(UNITS).find((k) => groups[`u_${k}`] != null) : null;
      // A bare "C" or "F" only means degrees when written in capitals after
      // an oven-sized number ("180C").
      if (unitKey && (unitKey === "c" || unitKey === "f") && /^[cf]$/i.test(unitText)) {
        if (unitText !== unitText.toUpperCase() || parseNumber(n1).value < 100) unitKey = null;
      }
      const unit = unitKey ? UNITS[unitKey] : null;
      const trailing = unitKey ? "" : (gap || "") + (unitText || "");

      const before = text.slice(0, offset);
      // Inside parentheses only weights and volumes scale ("(2 ounces; 57
      // g)"), and not when they give a package size; "(see note 2)" stays.
      const openParen = (() => {
        let depth = 0;
        for (let i = before.length - 1; i >= 0; i--) {
          if (before[i] === ")") depth++;
          else if (before[i] === "(" && depth-- === 0) return i;
        }
        return -1;
      })();
      const parenFixed =
        openParen >= 0 &&
        (!unit || (unit.kind !== "mass" && unit.kind !== "volume") || PACKAGE_RE.test(before.slice(0, openParen).trimEnd()));
      const afterTimes = /\d\s*[x×]\s*$/.test(before);
      const first = parseNumber(n1);
      const values = [first.value, n2 ? parseNumber(n2).value : null].filter((v) => v != null);
      if (values.some((v) => !isFinite(v))) return match;

      const scaling =
        scale && factor !== 1 && !parenFixed && !afterTimes && !(unit && (unit.kind === "temp" || unit.kind === "length"));
      const scaled = scaling ? values.map((v) => v * factor) : values;

      const converted = unit && units !== "original" ? convertAmount(scaled, unitKey, units, first.style) : null;
      if (converted) {
        const [out, label] = converted;
        const range = out.length > 1 ? `${out[0]}${sep}${out[1]}` : out[0];
        const joiner = label.startsWith("°") ? "" : gap && gap.includes("-") ? "-" : " ";
        return `${CHANGED}${range}${joiner}${label}${trailing}`;
      }
      if (!scaling) return match;
      const out = scaled.map((v) => formatScaled(v, first.style, unitKey));
      const range = out.length > 1 ? `${out[0]}${sep}${out[1]}` : out[0];
      return `${CHANGED}${range}${gap || ""}${unitText || ""}`;
    });
    return fixArticles(text);
  }

  function applyQuantities() {
    if (!state.shadow) return;
    const { factor, units } = state;
    state.shadow.querySelectorAll("[data-src]").forEach((el) => {
      const kind = el.dataset.q;
      el.textContent = transformQuantities(el.dataset.src, {
        factor: kind === "step" ? 1 : factor,
        units: kind === "serves" ? "original" : units,
        scale: kind !== "step"
      });
    });
    const label = [factor !== 1 ? `×${formatFraction(factor)}` : "", units !== "original" ? UNIT_LABELS[units] : ""]
      .filter(Boolean)
      .join(" · ");
    state.shadow.querySelectorAll("[data-adjust]").forEach((el) => {
      el.textContent = label;
      el.hidden = !label;
    });
    state.shadow.querySelectorAll("[data-factor]").forEach((btn) => {
      btn.setAttribute("aria-checked", String(Number(btn.dataset.factor) === factor));
    });
    state.shadow.querySelectorAll("[data-units]").forEach((btn) => {
      btn.setAttribute("aria-checked", String(btn.dataset.units === units));
    });
  }

  const UNIT_LABELS = { original: "as written", metric: "metric", us: "US" };

  function setFactor(factor) {
    state.factor = factor;
    applyQuantities();
  }

  function setUnits(units, persist = true) {
    state.units = units;
    applyQuantities();
    if (persist) savePref("units", units);
  }

  /* ------------------------------------------------------------------ */
  /* Keep the screen awake                                               */
  /* ------------------------------------------------------------------ */

  const canKeepAwake = "wakeLock" in navigator;

  async function acquireWakeLock() {
    if (!state.active || !state.keepAwake || state.wakeLock || document.visibilityState !== "visible") return;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (!state.active || !state.keepAwake) return lock.release();
      state.wakeLock = lock;
      lock.addEventListener("release", () => {
        if (state.wakeLock === lock) state.wakeLock = null;
      });
    } catch {}
  }

  function releaseWakeLock() {
    const lock = state.wakeLock;
    state.wakeLock = null;
    lock?.release().catch(() => {});
  }

  // The browser drops the lock whenever the tab is hidden; take it back.
  function onVisibilityChange() {
    if (document.visibilityState === "visible") acquireWakeLock();
  }

  function setKeepAwake(on, persist = true) {
    state.keepAwake = on;
    state.shadow?.querySelectorAll("[data-awake]").forEach((btn) => {
      btn.setAttribute("aria-checked", String((btn.dataset.awake === "on") === on));
    });
    if (on) acquireWakeLock();
    else releaseWakeLock();
    if (persist) savePref("keepAwake", on);
  }

  /* ------------------------------------------------------------------ */
  /* Print                                                               */
  /* ------------------------------------------------------------------ */

  // Hides the page behind the overlay when printing, so only the recipe
  // is printed (the overlay's own print styles are in STYLES).
  const PRINT_STYLE_ID = "chef-fito-print";
  function addPrintStyle() {
    if (document.getElementById(PRINT_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = PRINT_STYLE_ID;
    style.textContent = `@media print { html > body { display: none !important; } html { overflow: visible !important; } }`;
    document.documentElement.appendChild(style);
  }

  function printRecipe() {
    closeMenu(false);
    window.print();
  }

  /* ------------------------------------------------------------------ */
  /* Settings menu                                                       */
  /* ------------------------------------------------------------------ */

  function menuParts() {
    const shadow = state.shadow;
    return shadow ? [shadow.querySelector(".cf-menu-button"), shadow.querySelector(".cf-menu")] : [];
  }

  function isMenuOpen() {
    const [, menu] = menuParts();
    return !!menu && !menu.hidden;
  }

  function openMenu() {
    const [button, menu] = menuParts();
    if (!menu) return;
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    menu.querySelector("button:not([disabled])")?.focus({ preventScroll: true });
  }

  function closeMenu(restoreFocus = true) {
    const [button, menu] = menuParts();
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus) button.focus({ preventScroll: true });
  }

  function onShellPointerDown(event) {
    if (!isMenuOpen()) return;
    if (event.composedPath().some((el) => el.classList?.contains("cf-menu-wrap"))) return;
    closeMenu(false);
  }

  /* ------------------------------------------------------------------ */
  /* Overlay                                                             */
  /* ------------------------------------------------------------------ */

  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === "class") el.className = value;
      else if (key === "text") el.textContent = value;
      else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

  /* ------------------------------------------------------------------ */
  /* Pixel art                                                           */
  /* ------------------------------------------------------------------ */

  // Small pixel drawings are inline SVG rendered with crisp edges, so each
  // pixel stays a hard square at any whole-number scale. They're built as
  // DOM nodes (not data: URLs) so a page's CSP can't block them.
  const SVG_NS = "http://www.w3.org/2000/svg";

  function pixelArt(width, height, layers, className) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    if (className) svg.setAttribute("class", className);
    drawPixels(svg, layers);
    return svg;
  }

  function drawPixels(svg, layers) {
    svg.replaceChildren(
      ...layers.map(([fill, d]) => {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("fill", fill);
        path.setAttribute("d", d);
        return path;
      })
    );
  }

  // One-colour glyph from rows of "X" (filled) and "." (empty), drawn in
  // currentColor.
  function pixelGlyph(rows, className) {
    let d = "";
    rows.forEach((row, y) => {
      for (const m of row.matchAll(/X+/g)) d += `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`;
    });
    return pixelArt(rows[0].length, rows.length, [["currentColor", d]], className);
  }

  const PIXEL_CHECK = [
    "......X",
    ".....X.",
    "X...X..",
    ".X.X...",
    "..X...."
  ];

  // Text size: a pixel "A" with a minus or a plus.
  const PIXEL_SMALLER = [
    ".XXX.....",
    "X...X....",
    "X...X....",
    "XXXXX.XXX",
    "X...X....",
    "X...X....",
    "X...X...."
  ];

  const PIXEL_LARGER = [
    ".XXX.....",
    "X...X....",
    "X...X..X.",
    "XXXXX.XXX",
    "X...X..X.",
    "X...X....",
    "X...X...."
  ];

  // Settings menu: two sliders, on the same 7x7 grid and 1-pixel stroke
  // as the close cross so the two buttons carry the same weight.
  const PIXEL_MENU = [
    "....X..",
    "XXXXXXX",
    "....X..",
    ".......",
    ".X.....",
    "XXXXXXX",
    ".X....."
  ];

  // Arrows for cooking mode, and the timer's clock.
  const PIXEL_LEFT = ["...X", "..X.", ".X..", "X...", ".X..", "..X.", "...X"];
  const PIXEL_RIGHT = PIXEL_LEFT.map((row) => [...row].reverse().join(""));
  const PIXEL_UP = ["...X...", "..X.X..", ".X...X.", "X.....X"];
  const PIXEL_DOWN = [...PIXEL_UP].reverse();
  const PIXEL_CLOCK = [
    "..XXX..",
    ".X...X.",
    "X..X..X",
    "X..XX.X",
    "X.....X",
    ".X...X.",
    "..XXX.."
  ];

  const PIXEL_CLOSE = [
    "X.....X",
    ".X...X.",
    "..X.X..",
    "...X...",
    "..X.X..",
    ".X...X.",
    "X.....X"
  ];

  // The 16x16 chef from icons/icon.svg (keep the two in step; the toolbar
  // PNGs are rendered from that file by tools/make_icons.py).
  const CHEF_SPRITE = [
    ["#3d1209", "M4 0h8v1h-8zM2 1h2v1h-2zM12 1h2v1h-2zM1 2h1v1h-1zM14 2h1v1h-1zM1 3h1v1h-1zM14 3h1v1h-1zM1 4h1v1h-1zM14 4h1v1h-1zM2 5h1v1h-1zM13 5h1v1h-1zM3 6h1v1h-1zM12 6h1v1h-1zM3 7h1v1h-1zM12 7h1v1h-1zM2 8h1v1h-1zM6 8h1v1h-1zM9 8h1v1h-1zM13 8h1v1h-1zM2 9h1v1h-1zM6 9h1v1h-1zM9 9h1v1h-1zM13 9h1v1h-1zM3 10h1v1h-1zM12 10h1v1h-1zM4 11h1v1h-1zM11 11h1v1h-1zM3 12h2v1h-2zM11 12h2v1h-2zM2 13h1v1h-1zM4 13h1v1h-1zM11 13h1v1h-1zM13 13h1v1h-1zM3 14h2v1h-2zM11 14h2v1h-2zM4 15h1v1h-1zM7 15h2v1h-2zM11 15h1v1h-1z"],
    ["#fbf1ea", "M4 1h8v1h-8zM2 2h11v1h-11zM2 3h11v1h-11zM3 4h9v1h-9zM5 5h6v1h-6zM5 12h6v1h-6zM5 13h6v1h-6zM5 14h5v1h-5z"],
    ["#eec9bd", "M13 2h1v1h-1zM13 3h1v1h-1zM2 4h1v1h-1zM12 4h2v1h-2zM3 5h2v1h-2zM11 5h2v1h-2zM5 7h6v1h-6zM3 8h3v1h-3zM7 8h2v1h-2zM10 8h3v1h-3zM3 9h3v1h-3zM7 9h2v1h-2zM10 9h3v1h-3zM5 10h6v1h-6zM6 11h1v1h-1zM9 11h1v1h-1zM3 13h1v1h-1zM12 13h1v1h-1zM10 14h1v1h-1z"],
    ["#c23a1c", "M4 6h8v1h-8zM5 15h2v1h-2zM9 15h2v1h-2z"],
    ["#d3715a", "M7 11h2v1h-2z"],
    ["#e09f8b", "M4 7h1v1h-1zM11 7h1v1h-1zM4 10h1v1h-1zM11 10h1v1h-1zM5 11h1v1h-1zM10 11h1v1h-1z"]
  ];

  function chefSprite(className) {
    return pixelArt(16, 16, CHEF_SPRITE, `cf-sprite ${className || ""}`.trim());
  }

  // Header animations: 16x16 frames, one character per pixel ("." is
  // empty). The header plays a random one, then picks another.
  const CHEF_COLOURS = {
    B: "#a8693a",
    C: "#e8782a",
    G: "#b9b2ad",
    M: "#d3715a",
    N: "#6d9a3f",
    O: "#3d1209",
    P: "#f3d9a6",
    R: "#c23a1c",
    S: "#eec9bd",
    W: "#fbf1ea",
    Y: "#f0b93a",
    g: "#7d746f",
    s: "#e09f8b"
  };

  const CHEF_ANIMATIONS = {
    blinking: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSOSSOSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSMMSsO....",
        "...OOWWWWWWOO...",
        "..OSOWWWWWWOSO..",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSOSSOSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSMMSsO....",
        "...OOWWWWWWOO...",
        "..OSOWWWWWWOSO..",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSMMSsO....",
        "...OOWWWWWWOO...",
        "..OSOWWWWWWOSO..",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ]
    ],
    stirring: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO..O",
        "..OSSSOSSOSSSOOB",
        "..OSSSOSSOSSSOBO",
        "...OsSSSSSSsOBO.",
        ".G..OsSMMSsOSO..",
        ".OOOOOOOOOOBOOO.",
        "OgGGGGGGGGGGGGgO",
        "OgGGGGGGGGGGGGgO",
        ".OOOOOOOOOOOOOO."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO.O.",
        "..OSSSOSSOSSSOBO",
        ".GOSSSOSSOSSSOBO",
        "G..OsSSSSSSsOOBO",
        "....OsSMMSsOOSO.",
        ".OOOOOOOOOOOOBO.",
        "OgGGGGGGGGGGGGgO",
        "OgGGGGGGGGGGGGgO",
        ".OOOOOOOOOOOOOO."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        ".G.OsSSSSSSsO..O",
        "G.OSSSOSSOSSSOOB",
        "..OSSSOSSOSSSOBO",
        "...OsSSSSSSsOBO.",
        "....OsSMMSsOSO..",
        ".OOOOOOOOOOBOOO.",
        "OgGGGGGGGGGGGGgO",
        "OgGGGGGGGGGGGGgO",
        ".OOOOOOOOOOOOOO."
      ]
    ],
    chopping: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWOO.",
        ".OWWWWWWWWWWOGO.",
        ".OSWWWWWWWWWOGO.",
        "..OSSWWWWWWSOGO.",
        "...ORRRRRRRROOO.",
        "...OsSSSSSSsOBO.",
        "..OSSSOSSOSSOSSO",
        "..OSSSOSSOSSOSSO",
        "...OsSSSSSSsOOWO",
        "NN..OsSMMSsO.OWO",
        "NCCCCCCCCCCC.OWO",
        "OOOOOOOOOOOOOOOO",
        "OBBBBBBBBBBBBBBO",
        "OOOOOOOOOOOOOOOO"
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSOSSOSSSO..",
        "..OSSSOSSOSSSOOO",
        "...OsSSSSSSsOSSO",
        "NN..OsSMMSsOOBWO",
        "NCCCCCCCCCCCOGWO",
        "OOOOOOOOOOOOOOOO",
        "OBBBBBBBBBBBBBBO",
        "OOOOOOOOOOOOOOOO"
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSOSSOSSSO..",
        "..OSSSOSSOSSSOOO",
        "...OsSSSSSSsOSSO",
        "NN..OsSOOSsOOBWO",
        "NCCCCCCCCCCCOGWO",
        "OOOOOOOOOOOOOOOO",
        "OBBBBBBBBBBBCBBO",
        "OOOOOOOOOOOOOOOO"
      ]
    ],
    tasting: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSSOOSOOSSSO..",
        "...OsSSSSSSsOOO.",
        "....OsOGGOBBBSO.",
        "...OOWWOOWOOOO..",
        "..OSOWWWWWWOO...",
        "...OOWWWWWWOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        ".Y.ORRRRRRRRO...",
        "...OsSSSSSSsO.Y.",
        "..OSSSSSSSSSSO..",
        "..OSSOOSOOSSOOO.",
        "...OsSOGGOBBBSO.",
        "....OsSOOSOOOSO.",
        "...OOWWWWWWOSO..",
        "..OSOWWWWWWOO...",
        "...OOWWWWWWOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OYWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO.Y",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "Y.OSSSOSSOSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsOOO.",
        "....OsOGGOBBBSO.",
        "...OOWWOOWOOOO..",
        "..OSOWWWWWWOO...",
        "...OOWWWWWWOO...",
        "....ORROORRO...."
      ]
    ],
    flipping: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSOSSOSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsOOO.",
        "....OsSMMSsOOYYO",
        "...OOWWWWWWOOOOO",
        "..OSOWWWWWWOSggO",
        "...OOWWWWWSOOOOO",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRROOO.",
        "...OsSSSSSSsOYYO",
        "..OSSSOSSOSSSOO.",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsOOOO",
        "....OsSOOSsOSggO",
        "...OOWWWWWWOOOOO",
        "..OSOWWWWWWOO...",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOO.OOO.",
        "..OOWWWWWWWOYYYO",
        ".OWWWWWWWWWOOOOO",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSOSSOSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSOOSsOOOOO",
        "...OOWWWWWWOSggO",
        "..OSOWWWWWWOOOOO",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ]
    ],
    chefs_kiss: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSOSSOO....",
        "...OOWWWOSSO....",
        "..OSOWWWWOOO....",
        "...OOWWWWWWOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO.R.",
        "...OsSSSSSSsORRR",
        "..OSSSSSSSSSSORO",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSMOSSO....",
        "...OOWWWWOSSO...",
        "..OSOWWWWWOOO...",
        "...OOWWWWWWOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSOR.",
        "...ORRRRRRRRORRR",
        "...OsSSSSSSsO.R.",
        "..OSSSSSSSSSSO..",
        "..OSSSOSSOSSSO.Y",
        "...OsSSSSSSsO...",
        "....OsSMOSSO....",
        "...OOWWWWOSSO...",
        "..OSOWWWWWOOO...",
        "...OOWWWWWWOO...",
        "....ORROORRO...."
      ]
    ],
    reading: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSSOSSOSSSSO..",
        "...OsSSSSSSsO...",
        ".OOOOOOOOOOOOOO.",
        ".OWWWWWOOWWWWWO.",
        "OSOgggWOOgggWOSO",
        ".OWWWWWOOWWWWWO.",
        ".OOOOOOOOOOOOOO."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO...",
        ".OOOOOOOOOOOOOO.",
        ".OWWWWWOOWWWWWO.",
        "OSOgggWOOgggWOSO",
        ".OWWWWWOOWWWWWO.",
        ".OOOOOOOOOOOOOO."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSSSSOSSOSSO..",
        "...OsSSSSSSsO...",
        ".OOOOOOOOOOOOOO.",
        ".OWWWWWOOWWWWWO.",
        "OSOgggWOOgggWOSO",
        ".OWWWWWOOWWWWWO.",
        ".OOOOOOOOOOOOOO."
      ]
    ],
    napping: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSOOSSOOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSSSSsO....",
        "...OOWWWWWWOO...",
        "..OSOWWWWWWOSO..",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWgggg",
        ".OWWWWWWWWWWWSg.",
        ".OWWWWWWWWWWWgO.",
        ".OSWWWWWWWWWgggg",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSOOSSOOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSMSSsO....",
        "...OOWWWWWWOO...",
        "..OSOWWWWWWOSO..",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWggggO..",
        ".OWWWWWWWWWgWSO.",
        ".OWWWWWWWWgWWSO.",
        ".OSWWWWWWggggSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
        "..OSSSSSSSSSSO..",
        "..OSOOSSOOSSSO..",
        "...OsSSSSSSsO...",
        "....OsSOOSsO....",
        "...OOWWWWWWOO...",
        "..OSOWWWWWWOSO..",
        "...OOWWWWWSOO...",
        "....ORROORRO...."
      ]
    ],
    cake: [
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO.G.",
        "...OsSSSSSSsO..G",
        "..OSSSOSSOSSSOg.",
        "..OSSSOSSOSSSO..",
        "...OsSSSSSSsO.Y.",
        "....OsSMMSsO.OWO",
        ".OOOOOOOOOOOOOO.",
        "OSWRWWRWWRWWRWSO",
        ".OPPPPPPPPPPPPO.",
        ".OOOOOOOOOOOOOO."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO.G",
        "...ORRRRRRRRO.G.",
        "...OsSSSSSSsO..g",
        "..OSSSOSSOSSSOY.",
        "..OSSSOSSOSSSOY.",
        "...OsSSSSSSsO.R.",
        "....OsSMMSsO.OWO",
        ".OOOOOOOOOOOOOO.",
        "OSWRWWRWWRWWRWSO",
        ".OPPPPPPPPPPPPO.",
        ".OOOOOOOOOOOOOO."
      ],
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSOG",
        "..OSSWWWWWWSSOG.",
        "...ORRRRRRRRO..G",
        "...OsSSSSSSsO.g.",
        "..OSSSSSSSSSSO..",
        "..OSSSOSSOSSSO.Y",
        "...OsSSSSSSsO.RY",
        "....OsSMMSsO.OWO",
        ".OOOOOOOOOOOOOO.",
        "OSWRWWRWWRWWRWSO",
        ".OPPPPPPPPPPPPO.",
        ".OOOOOOOOOOOOOO."
      ]
    ],
    waving: [
      [
        "...OOOOOOOO.....",
        ".OOWWWWWWWWOO...",
        "OWWWWWWWWWWWSO..",
        "OWWWWWWWWWWWSO..",
        "OSWWWWWWWWWSSO..",
        ".OSSWWWWWWSSO...",
        "..ORRRRRRRRO.OO.",
        "..OsSSSSSSsOOSSO",
        ".OSSSOSSOSSSOSSO",
        ".OSSSOSSOSSSOWO.",
        "..OsSSSSSSsOWO..",
        "...OsSMMSsOWO...",
        "..OOWWWWWWWWO...",
        ".OSOWWWWWWOO....",
        "..OOWWWWWSOO....",
        "...ORROORRO....."
      ],
      [
        "...OOOOOOOO.....",
        ".OOWWWWWWWWOO...",
        "OWWWWWWWWWWWSO..",
        "OWWWWWWWWWWWSO..",
        "OSWWWWWWWWWSSO..",
        ".OSSWWWWWWSSO...",
        "..ORRRRRRRRO.OOO",
        "..OsSSSSSSsOOOSS",
        ".OSSSOSSOSSSOSSO",
        ".OSSSOSSOSSSOWO.",
        "..OsSSSSSSsOWO..",
        "...OsSMMSsOWO...",
        "..OOWWWWWWWWO...",
        ".OSOWWWWWWOO....",
        "..OOWWWWWSOO....",
        "...ORROORRO....."
      ],
      [
        "...OOOOOOOO.....",
        ".OOWWWWWWWWOO...",
        "OWWWWWWWWWWWSO..",
        "OWWWWWWWWWWWSO..",
        "OSWWWWWWWWWSSO..",
        ".OSSWWWWWWSSO...",
        "..ORRRRRRRRO.OO.",
        "..OsSSSSSSsOOSSO",
        ".OSSSSSSSSSSOSSO",
        ".OSSSOSSOSSSOWO.",
        "..OsSSSSSSsOWO..",
        "...OsSMMSsOWO...",
        "..OOWWWWWWWWO...",
        ".OSOWWWWWWOO....",
        "..OOWWWWWSOO....",
        "...ORROORRO....."
      ]
    ]
  };

  const CHEF_FRAME_MS = 360;
  const CHEF_LOOPS = 8; // times an animation plays before the next one

  // One frame's rows -> fill/path layers for pixelArt, merging runs of a colour.
  const chefFrameLayers = new Map();
  function chefLayers(rows) {
    let layers = chefFrameLayers.get(rows);
    if (layers) return layers;
    const paths = {};
    rows.forEach((row, y) => {
      for (const m of row.matchAll(/([^.])\1*/g)) {
        const w = m[0].length;
        paths[m[1]] = (paths[m[1]] || "") + `M${m.index} ${y}h${w}v1h-${w}z`;
      }
    });
    layers = Object.entries(paths).map(([c, d]) => [CHEF_COLOURS[c], d]);
    chefFrameLayers.set(rows, layers);
    return layers;
  }

  // Plays a random animation on the header chef, then another, until the
  // overlay closes. Reduced motion keeps the still chef.
  function startChefAnimation(svg) {
    stopChefAnimation();
    if (!svg || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const names = Object.keys(CHEF_ANIMATIONS);
    let current = null;
    let tick = 0;
    const pick = () => {
      const choices = names.filter((n) => n !== current);
      current = choices[Math.floor(Math.random() * choices.length)];
      tick = 0;
    };
    const draw = () => {
      const frames = CHEF_ANIMATIONS[current];
      drawPixels(svg, chefLayers(frames[tick % frames.length]));
    };
    pick();
    draw();
    state.chefTimer = setInterval(() => {
      tick += 1;
      if (tick >= CHEF_ANIMATIONS[current].length * CHEF_LOOPS) pick();
      draw();
    }, CHEF_FRAME_MS);
  }

  function stopChefAnimation() {
    clearInterval(state.chefTimer);
    state.chefTimer = null;
  }

  function toggle() {
    if (state.active) close();
    else open();
  }

  // Inter ships with the extension (fonts/). It is registered on the page's
  // font set (fonts declared inside a shadow root are ignored) under its own
  // family name, and loaded from bytes so page CSP rules can't block it.
  const FONT_FAMILY = "Chef Fito Inter";
  const FONT_FILES = [
    ["400", "fonts/inter-latin-400-normal.woff2"],
    ["500", "fonts/inter-latin-500-normal.woff2"]
  ];

  function loadFonts() {
    if (window.__chefFitoFontsLoaded || !document.fonts) return;
    window.__chefFitoFontsLoaded = true;
    FONT_FILES.forEach(async ([weight, path]) => {
      try {
        const res = await fetch(chrome.runtime.getURL(path));
        const face = new FontFace(FONT_FAMILY, await res.arrayBuffer(), { weight, style: "normal" });
        document.fonts.add(await face.load());
      } catch {
        // Falls back to the system sans-serif.
      }
    });
  }

  function open() {
    if (state.active) return;
    loadFonts();

    // Re-use the extraction when reopening on the same page. Ticked items
    // survive a hand-over only if the recipe still has the same shape.
    if (state.url !== location.href || !state.recipe) {
      const recipe = extractRecipe();
      const shape = recipeShape(recipe);
      if (state.url !== location.href) state.factor = 1;
      if (state.url !== location.href || state.shape !== shape) {
        state.checkedIngredients.clear();
        state.doneSteps.clear();
      }
      state.url = location.href;
      state.shape = shape;
      state.recipe = recipe;
      state.cook = null;
    }

    const root = document.createElement(ROOT_TAG);
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Chef Fito");
    root.style.setProperty("--cf-scale", String(state.scale));
    root.dataset.theme = currentTheme();

    const shadow = root.attachShadow({ mode: "open" });
    shadow.append(h("style", { text: STYLES }), render(state.recipe));

    state.root = root;
    state.shadow = shadow;
    state.active = true;
    state.previousFocus = document.activeElement;

    state.previousHtmlOverflow = document.documentElement.style.overflow;
    state.previousBodyOverflow = document.body ? document.body.style.overflow : "";
    document.documentElement.style.overflow = "hidden";
    if (document.body) document.body.style.overflow = "hidden";

    document.documentElement.appendChild(root);
    applyScale(state.scale, false);
    applyTheme(null, false);
    applyQuantities();
    if (canKeepAwake) setKeepAwake(state.keepAwake, false);
    addPrintStyle();
    updateProgress();
    startChefAnimation(shadow.querySelector(".cf-brand-chef"));

    window.addEventListener("keydown", onKeyDown, true);
    shadow.addEventListener("pointerdown", onShellPointerDown);
    document.addEventListener("visibilitychange", onVisibilityChange);

    // Focus the panel itself: keyboard scrolling works straight away and no
    // focus ring appears on a button nobody pressed.
    shadow.querySelector(".cf-shell").focus({ preventScroll: true });
    loadPrefs();
  }

  function close() {
    if (!state.active) return;
    state.active = false;
    state.cooking = false;
    stopChefAnimation();
    stopTimer();

    window.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    releaseWakeLock();
    document.getElementById(PRINT_STYLE_ID)?.remove();

    state.root?.remove();
    state.root = null;
    state.shadow = null;

    document.documentElement.style.overflow = state.previousHtmlOverflow;
    if (document.body) document.body.style.overflow = state.previousBodyOverflow;

    const prev = state.previousFocus;
    state.previousFocus = null;
    if (prev && typeof prev.focus === "function" && document.contains(prev)) {
      prev.focus({ preventScroll: true });
    }
  }

  function onKeyDown(event) {
    if (!state.active) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // Escape closes the menu first, then cooking mode, then the overlay.
      if (isMenuOpen()) closeMenu();
      else if (state.cooking) exitCook();
      else close();
      return;
    }

    // Arrow keys move between steps in cooking mode.
    if (state.cooking && !isMenuOpen() && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
      const back = event.key === "ArrowLeft" || event.key === "ArrowUp";
      if (forward || back) {
        event.preventDefault();
        event.stopPropagation();
        if (forward) cookNext();
        else cookPrev();
        return;
      }
    }

    // Keep keyboard focus inside the overlay.
    if (event.key === "Tab") {
      const focusables = Array.from(
        state.shadow.querySelectorAll("button:not([disabled]), input, [tabindex='0']")
      ).filter((el) => el.getClientRects().length > 0 && !el.closest("[inert]")); // skips the closed menu and hidden steps
      if (!focusables.length) return;
      const index = focusables.indexOf(state.shadow.activeElement);
      const last = focusables.length - 1;
      let next = null;
      if (index === -1) next = event.shiftKey ? last : 0;
      else if (event.shiftKey && index === 0) next = last;
      else if (!event.shiftKey && index === last) next = 0;
      if (next !== null) {
        event.preventDefault();
        focusables[next].focus();
      }
    }
  }

  // A labelled row of radio buttons in the settings menu.
  function menuChoices(label, key, options, onPick) {
    const labelId = `cf-${key}-label`;
    return h(
      "div",
      { class: "cf-menu-row" },
      h("span", { class: "cf-menu-label", id: labelId, text: label }),
      h(
        "div",
        { class: "cf-segmented", role: "radiogroup", "aria-labelledby": labelId },
        options.map(([value, text]) =>
          h("button", {
            class: "cf-segment",
            role: "radio",
            "aria-checked": "false",
            [`data-${key}`]: String(value),
            text,
            onclick: () => onPick(String(value))
          })
        )
      )
    );
  }

  function render(recipe) {
    const meta = recipe.meta || {};
    const metaItems = [
      ["Serves", meta.servings],
      ["Prep", meta.prepTime],
      ["Cook", meta.cookTime],
      ["Total", meta.totalTime]
    ].filter(([, value]) => value);

    const hasIngredients = recipe.ingredientGroups.some((g) => g.items.length);
    const hasSteps = recipe.stepGroups.some((g) => g.steps.length);

    const toolbar = h(
      "div",
      { class: "cf-toolbar" },
      h(
        "div",
        { class: "cf-brand" },
        // In cooking mode the brand gives way to a way back to the recipe,
        // on the left like a back button, away from the close cross.
        h(
          "button",
          { class: "cf-tool cf-back", "aria-label": "Back to the recipe", title: "Back to the recipe (Esc)", onclick: () => exitCook() },
          pixelGlyph(PIXEL_LEFT, "cf-arrow-x"),
          h("span", { text: "Recipe" })
        ),
        // The recipe and the site it's from, under the way back.
        h(
          "div",
          { class: "cf-cook-title" },
          h("span", { class: "cf-cook-name", text: recipe.title || "" }),
          h("span", { class: "cf-cook-site", text: location.hostname.replace(/^www\./, "") })
        ),
        chefSprite("cf-brand-chef"),
        h(
          "div",
          { class: "cf-brand-text" },
          h("span", { class: "cf-app-name", text: "Chef Fito" }),
          h(
            "span",
            { class: "cf-source" },
            "is cooking a recipe from ",
            h("span", { class: "cf-source-site", text: location.hostname.replace(/^www\./, "") })
          )
        )
      ),
      h(
        "div",
        { class: "cf-tools" },
        h(
          "button",
          { class: "cf-tool cf-timer-pill", hidden: true, onclick: onTimerPill },
          pixelGlyph(PIXEL_CLOCK),
          h("span")
        ),
        h(
          "div",
          { class: "cf-menu-wrap" },
          h(
            "button",
            {
              class: "cf-tool cf-menu-button",
              "aria-label": "Settings",
              title: "Settings",
              "aria-haspopup": "true",
              "aria-expanded": "false",
              "aria-controls": "cf-menu",
              onclick: () => (isMenuOpen() ? closeMenu() : openMenu())
            },
            pixelGlyph(PIXEL_MENU)
          ),
          h(
            "div",
            { class: "cf-menu", id: "cf-menu", role: "group", "aria-label": "Settings", hidden: true },
            h(
              "div",
              { class: "cf-menu-row" },
              h("span", { class: "cf-menu-label", id: "cf-theme-label", text: "Theme" }),
              h(
                "div",
                { class: "cf-segmented", role: "radiogroup", "aria-labelledby": "cf-theme-label" },
                ["light", "dark"].map((theme) =>
                  h("button", {
                    class: "cf-segment",
                    role: "radio",
                    "aria-checked": "false",
                    "data-theme-option": theme,
                    text: theme,
                    onclick: () => applyTheme(theme)
                  })
                )
              )
            ),
            h(
              "div",
              { class: "cf-menu-row" },
              h("span", { class: "cf-menu-label", text: "Text size" }),
              h(
                "div",
                { class: "cf-stepper" },
                h(
                  "button",
                  {
                    class: "cf-tool cf-size",
                    "data-action": "smaller",
                    "aria-label": "Smaller text",
                    title: "Smaller text",
                    onclick: () => applyScale(state.scale - SCALE_STEP)
                  },
                  pixelGlyph(PIXEL_SMALLER)
                ),
                h("span", { class: "cf-scale-value", "data-scale-value": "", "aria-live": "polite" }),
                h(
                  "button",
                  {
                    class: "cf-tool cf-size",
                    "data-action": "larger",
                    "aria-label": "Larger text",
                    title: "Larger text",
                    onclick: () => applyScale(state.scale + SCALE_STEP)
                  },
                  pixelGlyph(PIXEL_LARGER)
                )
              )
            ),
            menuChoices("Servings", "factor", [[0.5, "½×"], [1, "1×"], [2, "2×"], [3, "3×"]], (v) => setFactor(Number(v))),
            menuChoices("Units", "units", Object.entries(UNIT_LABELS), (v) => setUnits(v)),
            canKeepAwake
              ? menuChoices("Keep screen on", "awake", [["off", "off"], ["on", "on"]], (v) => setKeepAwake(v === "on"))
              : null,
            h(
              "div",
              { class: "cf-menu-row" },
              h("button", { class: "cf-menu-action", "data-action": "print", onclick: printRecipe, text: "Print or save as PDF" })
            )
          )
        ),
        h(
          "button",
          {
            class: "cf-tool cf-close",
            "aria-label": "Close Chef Fito",
            title: "Close (Esc)",
            onclick: close
          },
          pixelGlyph(PIXEL_CLOSE)
        )
      )
    );

    let hero = null;
    if (recipe.image) {
      hero = h(
        "div",
        { class: "cf-hero" },
        h("img", {
          src: recipe.image,
          alt: "",
          referrerpolicy: "no-referrer-when-downgrade",
          onerror: (e) => e.currentTarget.parentElement.remove()
        })
      );
    }

    // The photo is a thumbnail beside the title, so the ingredients and
    // method stay on the first screen.
    const header = h(
      "header",
      { class: hero ? "cf-header has-hero" : "cf-header" },
      hero,
      h("h1", { class: "cf-title", id: "cf-title", text: recipe.title || "Recipe" }),
      metaItems.length
        ? h(
            "dl",
            { class: "cf-meta" },
            metaItems.map(([label, value]) =>
              h(
                "div",
                { class: "cf-meta-item" },
                h("dt", { text: label }),
                label === "Serves" ? h("dd", { "data-src": value, "data-q": "serves", text: value }) : h("dd", { text: value })
              )
            )
          )
        : null,
      hasSteps
        ? h(
            "button",
            { class: "cf-start", onclick: () => enterCook() },
            h("span", { class: "cf-start-label", text: "Start cooking" }),
            pixelGlyph(PIXEL_RIGHT, "cf-arrow-x")
          )
        : null
    );

    let main;
    if (!hasIngredients && !hasSteps) {
      main = h(
        "div",
        { class: "cf-nothing" },
        chefSprite("cf-sprite-large"),
        h("p", { text: "Couldn't find a recipe on this page." }),
        h("p", {
          class: "cf-muted",
          text: "Chef Fito works best on recipe pages that use standard recipe markup. Try opening the recipe itself rather than a list or search page."
        })
      );
    } else {
      const subRecipes = pairSubRecipes(recipe);
      main = subRecipes
        ? renderSubRecipes(subRecipes)
        : h(
            "main",
            { class: "cf-main" },
            renderIngredients(recipe.ingredientGroups, 0),
            renderSteps(recipe.stepGroups, 0)
          );
    }

    // Shown once every step is ticked off (see updateProgress).
    const finish = hasSteps
      ? h(
          "div",
          { class: "cf-finish", hidden: true, role: "status" },
          chefSprite("cf-sprite-large"),
          h("p", { text: "All done. Enjoy!" })
        )
      : null;

    return h(
      "div",
      { class: "cf-shell", tabindex: "-1" },
      toolbar,
      h("div", { class: "cf-card" }, header, main, finish),
      h("div", { class: "cf-cook", tabindex: "-1", role: "region", "aria-label": "Cooking mode" })
    );
  }

  // When a page bundles several recipes (a main dish plus its sides) and both
  // lists are split under the same headings, pair them up so each sub-recipe
  // gets its own block. Returns null when they don't line up cleanly; the
  // caller then shows one ingredients column and one method column.
  function pairSubRecipes(recipe) {
    const ingredientGroups = recipe.ingredientGroups;
    const stepGroups = recipe.stepGroups;
    const all = [...ingredientGroups, ...stepGroups];
    if (all.length < 3 || all.some((g) => !g.name)) return null;

    const key = (name) => name.toLowerCase().replace(/\s+/g, " ").trim();
    const subs = new Map();
    const add = (groups, field, listKey) => {
      let start = 0;
      for (const group of groups) {
        const k = key(group.name);
        if (!subs.has(k)) subs.set(k, { name: group.name, ingredients: null, steps: null });
        const sub = subs.get(k);
        if (sub[field]) return false; // same heading twice: can't pair reliably
        sub[field] = { list: group[listKey], start };
        start += group[listKey].length;
      }
      return true;
    };
    if (!add(ingredientGroups, "ingredients", "items") || !add(stepGroups, "steps", "steps")) return null;

    const result = Array.from(subs.values());
    if (result.filter((s) => s.ingredients && s.steps).length < 2) return null;
    return result;
  }

  function renderSubRecipes(subs) {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const jump = h(
      "nav",
      { class: "cf-jump", "aria-label": "Jump to" },
      subs.map((sub, i) =>
        h("button", {
          class: "cf-jump-link",
          text: sub.name,
          onclick: () =>
            state.shadow
              .getElementById(`cf-sub-${i}`)
              .scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" })
        })
      )
    );

    return h(
      "main",
      { class: "cf-subrecipes" },
      jump,
      subs.map((sub, i) =>
        h(
          "section",
          { class: "cf-subrecipe", id: `cf-sub-${i}`, "aria-labelledby": `cf-sub-${i}-title` },
          h("h2", { class: "cf-subrecipe-title", id: `cf-sub-${i}-title`, text: sub.name }),
          h(
            "div",
            { class: sub.ingredients && sub.steps ? "cf-main" : "cf-main is-single" },
            sub.ingredients
              ? renderIngredients([{ name: null, items: sub.ingredients.list }], sub.ingredients.start)
              : null,
            sub.steps ? renderSteps([{ name: null, steps: sub.steps.list }], sub.steps.start) : null
          )
        )
      )
    );
  }

  function progressBadge(kind, start, count) {
    return h("span", {
      class: "cf-progress",
      "data-progress": kind,
      "data-start": String(start),
      "data-count": String(count)
    });
  }

  function renderIngredients(groups, startIndex) {
    const total = groups.reduce((n, g) => n + g.items.length, 0);
    const headingId = `cf-ing-${startIndex}`;
    const section = h(
      "section",
      { class: "cf-ingredients", "aria-labelledby": headingId },
      h(
        "h2",
        { id: headingId },
        h("span", {}, "Ingredients", h("span", { class: "cf-adjust", "data-adjust": "", hidden: true })),
        progressBadge("ingredients", startIndex, total)
      )
    );

    if (!groups.length) {
      section.append(h("p", { class: "cf-empty", text: "No ingredients detected." }));
      return section;
    }

    let ingredientIndex = startIndex;
    for (const group of groups) {
      if (group.name && groups.length > 1) section.append(h("h3", { text: group.name }));
      section.append(renderIngredientList(group.items, ingredientIndex));
      ingredientIndex += group.items.length;
    }
    return section;
  }

  function renderIngredientList(items, startIndex) {
    return h(
      "ul",
      {},
      items.map((text, i) => {
        const index = startIndex + i;
        return h(
          "li",
          { class: state.checkedIngredients.has(index) ? "is-done" : null, "data-ing": String(index) },
          ingredientCheck(index, text)
        );
      })
    );
  }

  // One tickable ingredient. The same ingredient can be on screen twice (the
  // list and cooking mode); every copy sits in an element with data-ing.
  function ingredientCheck(index, text) {
    return h(
      "label",
      { class: "cf-ingredient" },
      h("input", {
        type: "checkbox",
        checked: state.checkedIngredients.has(index),
        onchange: (e) => setIngredient(index, e.currentTarget.checked)
      }),
      h("span", { class: "cf-check", "aria-hidden": "true" }, pixelGlyph(PIXEL_CHECK)),
      h("span", { class: "cf-ingredient-text", "data-src": text, "data-q": "ing", text })
    );
  }

  function setIngredient(index, checked) {
    if (checked) state.checkedIngredients.add(index);
    else state.checkedIngredients.delete(index);
    state.shadow?.querySelectorAll(`[data-ing="${index}"]`).forEach((row) => {
      row.classList.toggle("is-done", checked);
      const input = row.querySelector("input");
      if (input) input.checked = checked;
    });
    updateProgress();
  }

  function renderSteps(groups, startIndex) {
    const headingId = `cf-steps-${startIndex}`;
    const section = h(
      "section",
      { class: "cf-steps", "aria-labelledby": headingId },
      h("h2", { id: headingId }, "Method")
    );

    if (!groups.length) {
      section.append(h("p", { class: "cf-empty", text: "No steps detected." }));
      return section;
    }

    let stepIndex = startIndex;
    for (const group of groups) {
      if (group.name && groups.length > 1) section.append(h("h3", { text: group.name }));
      section.append(
        h(
          "ol",
          {},
          // Steps are finished in cooking mode; here they only show it.
          group.steps.map((text) => {
            const index = stepIndex++;
            return h("li", {
              class: state.doneSteps.has(index) ? "is-done" : null,
              "data-index": String(index),
              "data-src": text,
              "data-q": "step",
              text
            });
          })
        )
      );
    }
    return section;
  }

  function updateProgress() {
    if (!state.shadow) return;

    state.shadow.querySelectorAll("[data-progress]").forEach((el) => {
      const start = Number(el.dataset.start);
      const count = Number(el.dataset.count);
      const set = el.dataset.progress === "ingredients" ? state.checkedIngredients : state.doneSteps;
      let n = 0;
      for (const i of set) if (i >= start && i < start + count) n++;
      el.textContent = count ? `${n}/${count}` : "";
    });

    // In each method list, highlight the first step that isn't done yet
    // (once you've started on it).
    state.shadow.querySelectorAll(".cf-steps").forEach((section) => {
      const items = Array.from(section.querySelectorAll("li[data-index]"));
      const started = items.some((li) => state.doneSteps.has(Number(li.dataset.index)));
      let currentSet = false;
      for (const li of items) {
        const isCurrent = started && !currentSet && !state.doneSteps.has(Number(li.dataset.index));
        li.classList.toggle("is-current", isCurrent);
        if (isCurrent) currentSet = true;
      }
    });

    const steps = Array.from(state.shadow.querySelectorAll(".cf-steps li[data-index]"));
    const finish = state.shadow.querySelector(".cf-finish");
    if (finish) finish.hidden = !steps.every((li) => state.doneSteps.has(Number(li.dataset.index)));

    // Once cooking has started, the button picks up where you left off.
    const start = state.shadow.querySelector(".cf-start-label");
    if (start) {
      const next = steps.findIndex((li) => !state.doneSteps.has(Number(li.dataset.index)));
      const started = steps.some((li) => state.doneSteps.has(Number(li.dataset.index)));
      start.textContent = started && next >= 0 ? `Continue cooking: step ${next + 1}` : "Start cooking";
    }
  }

  /* ------------------------------------------------------------------ */
  /* Cooking mode: one step at a time                                    */
  /* ------------------------------------------------------------------ */

  // Words that say how much, or how something is prepared, rather than what
  // it is. Ingredients are matched to steps on the words that are left.
  const NOT_INGREDIENT = new Set(
    `a an the and or of for to with without into in on at by as from plus extra about approx
    large small medium big fresh freshly finely roughly thinly coarsely chopped diced sliced minced grated
    ground crushed peeled melted softened beaten whole halved quartered cut cubed cooked uncooked raw
    piece pieces room temperature taste optional divided packed heaped heaping level good quality cold warm hot
    dry dried frozen tinned canned drained rinsed trimmed shredded toasted lightly well some more needed serve serving
    cup cups tbsp tbsps tsp tsps tablespoon tablespoons teaspoon teaspoons gram grams ounce ounces pound pounds
    lb lbs pinch handful dash can cans tin tins clove cloves slice slices sprig sprigs bunch stick sticks pack packet
    ml cl dl kg litre litres liter liters
    de da do das dos del la las los el le les un une des du au aux et ou con com sem para per di della delle dello degli
    il lo gli em en al ao und oder mit fur zum zur der die das ein eine einer
    picado picada picados picadas cortado cortada cortados fatiado fatiada ralado ralada moido moida pequeno pequena
    grande grandes medio media fresco fresca frescos colher colheres xicara xicaras gosto cucharada cucharadas
    cucharadita cucharaditas taza tazas cucchiaio cucchiai cucchiaino cucchiaini cuillere cuilleres soupe gros grosse
    petit petite hache hachee frais fraiche etwas prise`
      .split(/\s+/)
      .filter(Boolean)
  );

  // Lower case, without accents, and without a plural or final "e", so that
  // "eggs" finds "egg" and "olives" finds "olive".
  function ingredientWords(text) {
    const words = text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/\p{L}+/gu) || [];
    return words
      .filter((w) => w.length >= 3 && !NOT_INGREDIENT.has(w))
      .map((w) => (w.length > 3 ? w.replace(/(?:es|s|e)$/, "") : w));
  }

  // The words that name an ingredient: what's left once amounts, notes in
  // brackets and anything after a comma ("butter, melted") are gone.
  function ingredientKeys(text) {
    const name = text.replace(/\([^)]*\)/g, " ").split(/[,;]|\s[-–]\s/)[0];
    const keys = ingredientWords(name);
    return uniq(keys.length ? keys : ingredientWords(text));
  }

  // The ingredients a step mentions. When two match on the same word, the
  // closer match wins: "crack in the eggs" is the eggs, not the egg yolks.
  function matchStep(stepText, candidates) {
    const words = new Set(ingredientWords(stepText));
    const hits = [];
    for (const item of candidates) {
      const matched = item.keys.filter((k) => words.has(k));
      if (matched.length) hits.push({ item, matched, score: matched.length / item.keys.length });
    }
    return hits
      .filter((hit) => !hits.some((other) => other.score > hit.score && hit.matched.every((k) => other.matched.includes(k))))
      .map((hit) => hit.item);
  }

  // How long a step says to wait, in minutes ("simmer for 10-15 minutes"
  // gives 10, so you check early). 0 when it names no time.
  const DURATION_RE =
    /(\d+(?:[.,]\d+)?)(?:\s*(?:-|–|to|a|or|ou|o|bis)\s*\d+(?:[.,]\d+)?)?\s*(hours?|hrs?|horas?|ore|heures?|stunden?|minutes?|mins?|minutos?|minuti|minuten)(?!\p{L})/iu;

  function stepMinutes(text) {
    const m = text.match(DURATION_RE);
    if (!m) return 0;
    const minutes = parseFloat(m[1].replace(",", ".")) * (/^(h|ore|stund)/i.test(m[2]) ? 60 : 1);
    return minutes > 0 && minutes <= 24 * 60 ? minutes : 0;
  }

  function minutesLabel(minutes) {
    if (minutes < 60) return `${Math.round(minutes * 10) / 10} min`;
    const hours = Math.floor(minutes / 60);
    const rest = Math.round(minutes % 60);
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }

  // Steps in one list (across method sections), each with the ingredients
  // it uses. When sections of both lists share a name ("For the sauce"),
  // a step only looks at its own section's ingredients.
  function cookData() {
    if (state.cook) return state.cook;
    const recipe = state.recipe;
    let n = 0;
    const groups = recipe.ingredientGroups.map((g) => ({
      name: g.name,
      items: g.items.map((text) => ({ index: n++, text, keys: ingredientKeys(text) }))
    }));
    const all = groups.flatMap((g) => g.items);
    const key = (name) => (name || "").toLowerCase().replace(/\s+/g, " ").trim();
    const steps = [];
    for (const g of recipe.stepGroups) {
      const own = g.name ? groups.find((ig) => ig.name && key(ig.name) === key(g.name)) : null;
      for (const text of g.steps) {
        steps.push({
          index: steps.length,
          text,
          group: recipe.stepGroups.length > 1 ? g.name : null,
          ingredients: matchStep(text, own ? own.items : all),
          minutes: stepMinutes(text)
        });
      }
    }
    state.cook = { groups, steps };
    return state.cook;
  }

  function enterCook(step) {
    if (!state.shadow) return;
    const { steps } = cookData();
    if (!steps.length) return;
    closeMenu(false);
    state.cooking = true;
    state.cookStep = step ?? Math.max(0, steps.findIndex((s) => !state.doneSteps.has(s.index)));
    state.shadow.querySelector(".cf-shell").classList.add("is-cooking");
    renderCook();
    state.shadow.querySelector(".cf-cook").focus({ preventScroll: true });
  }

  function exitCook() {
    if (!state.cooking || !state.shadow) return;
    closeMenu(false);
    state.cooking = false;
    state.shadow.querySelector(".cf-shell").classList.remove("is-cooking");
    state.shadow.querySelector(".cf-cook").replaceChildren();
    // Steps finished in cooking mode show as done in the method list.
    state.shadow.querySelectorAll(".cf-steps li[data-index]").forEach((li) => {
      li.classList.toggle("is-done", state.doneSteps.has(Number(li.dataset.index)));
    });
    updateProgress();
    state.shadow.querySelector(".cf-start")?.focus({ preventScroll: true });
  }

  // Next finishes the step you're on; previous takes you back to redo one.
  function cookNext() {
    const { steps } = cookData();
    if (state.cookStep >= steps.length) return;
    state.doneSteps.add(state.cookStep);
    state.cookStep += 1;
    renderCook();
  }

  function cookPrev() {
    if (state.cookStep <= 0) return;
    state.cookStep -= 1;
    state.doneSteps.delete(state.cookStep);
    renderCook();
  }

  function cookJump(index) {
    state.cookStep = index;
    renderCook();
  }

  // Every step is laid out in the same spot, one on top of the other, so
  // the box is as tall as the longest step and nothing moves from one step
  // to the next. Moving on just changes which one shows (see updateCook).
  function renderCook() {
    const view = state.shadow?.querySelector(".cf-cook");
    if (!view) return;
    const { steps } = cookData();
    const i = state.cookStep;
    const finished = i >= steps.length;

    if (finished || !view.querySelector(".cf-cook-stack")) {
      // Keep keyboard focus on the same control (previous, back...) when
      // switching between the steps and the "all done" screen.
      const active = state.shadow.activeElement;
      const focusKey = view.contains(active) ? active.closest("[data-key]")?.dataset.key || "" : null;
      view.replaceChildren(...(finished ? [cookFinished()] : cookCard(steps)));
      applyQuantities();
      if (!finished) updateCook(view, steps, i);
      if (focusKey !== null) {
        const again = focusKey && view.querySelector(`[data-key="${focusKey}"]:not([disabled])`);
        (again || view).focus({ preventScroll: true });
      }
    } else {
      updateCook(view, steps, i);
    }
    updateTimers();
  }

  const stepLabel = (step, total) => [step.group, `Step ${step.index + 1} of ${total}`].filter(Boolean).join(" · ");

  function cookText(step) {
    return h("p", { class: "cf-cook-text", "data-src": step.text, "data-q": "step", text: step.text });
  }

  function cookIngredient(item, extraClass) {
    const classes = ["cf-cook-ing", extraClass, state.checkedIngredients.has(item.index) ? "is-done" : null];
    return h("div", { class: classes.filter(Boolean).join(" "), "data-ing": String(item.index) }, ingredientCheck(item.index, item.text));
  }

  function navButton(dir, text) {
    const forward = dir > 0;
    return h(
      "button",
      { class: forward ? "cf-cook-nav is-next" : "cf-cook-nav", "data-key": forward ? "next" : "prev", title: text, onclick: forward ? cookNext : cookPrev },
      forward ? null : pixelGlyph(PIXEL_LEFT, "cf-arrow-x"),
      h("span", { text }),
      forward ? pixelGlyph(PIXEL_RIGHT, "cf-arrow-x") : null
    );
  }

  // A thin progress line, the steps, and a bar of previous / x of n / next.
  function cookCard(steps) {
    return [
      h("div", { class: "cf-cook-line", "aria-hidden": "true" }, h("span")),
      h("div", { class: "cf-cook-scroll" }, h("div", { class: "cf-cook-card" }, h("div", { class: "cf-cook-stack" }, steps.map((step) => cookSlide(step, steps))))),
      h(
        "div",
        { class: "cf-cook-bar" },
        navButton(-1, "Previous"),
        h("span", { class: "cf-cook-count", "aria-live": "polite" }),
        navButton(1, "Next")
      )
    ];
  }

  // One step, with the ingredients it uses beside it.
  function cookSlide(step, steps) {
    const need = step.ingredients.length
      ? h(
          "div",
          { class: "cf-cook-need" },
          h("p", { class: "cf-cook-label", text: "You'll need" }),
          h("div", { class: "cf-cook-need-list" }, step.ingredients.map((item) => cookIngredient(item)))
        )
      : null;
    return h(
      "section",
      { class: "cf-cook-slide", "aria-label": `Step ${step.index + 1}` },
      h("p", { class: "cf-cook-label", text: stepLabel(step, steps.length) }),
      h(
        "div",
        { class: need ? "cf-cook-beside" : "cf-cook-beside is-alone" },
        h("div", { class: "cf-cook-beside-step" }, cookText(step), timerButton(step)),
        need
      )
    );
  }

  // Shows step i. Steps before it wait to the left and steps after it to the
  // right, so the old one slides out and the new one in the way you're going.
  function updateCook(view, steps, i) {
    view.querySelectorAll(".cf-cook-slide").forEach((slide, j) => {
      slide.classList.toggle("is-current", j === i);
      slide.classList.toggle("is-before", j < i);
      slide.classList.toggle("is-after", j > i);
      slide.inert = j !== i;
    });
    // Set through the CSSOM: a style attribute can be blocked by page CSP.
    view.querySelector(".cf-cook-line span").style.width = `${((i + 1) / steps.length) * 100}%`;
    view.querySelector(".cf-cook-count").textContent = `${i + 1} / ${steps.length}`;
    view.querySelector("[data-key='prev']").disabled = i === 0;
    const label = i === steps.length - 1 ? "Finish" : "Next";
    const next = view.querySelector("[data-key='next']");
    next.title = label;
    next.querySelector("span").textContent = label;
    view.querySelector(".cf-cook-scroll").scrollTo(0, 0);
  }

  function cookFinished() {
    return h(
      "div",
      { class: "cf-cook-done", role: "status" },
      chefSprite("cf-sprite-large"),
      h("p", { class: "cf-cook-done-title", text: "All done. Enjoy!" }),
      h(
        "div",
        { class: "cf-cook-done-actions" },
        h("button", { class: "cf-cook-nav", "data-key": "prev", onclick: cookPrev }, pixelGlyph(PIXEL_LEFT, "cf-arrow-x"), h("span", { text: "Last step" })),
        h("button", { class: "cf-cook-nav is-next", "data-key": "back", onclick: () => exitCook(), text: "Back to the recipe" })
      )
    );
  }

  /* Timer: one at a time, started from a step that names a time. While it
     runs, the step shows the time left with pause, restart and stop. It
     keeps running when you move on, shown in the toolbar, and beeps at the
     end. */

  function timerButton(step) {
    if (!step.minutes) return null;
    const start = () => startTimer(step.index, step.minutes, "pause");
    const control = (action, text, onclick) =>
      h("button", { class: "cf-timer-btn", "data-timer-action": action, "data-key": `timer-${action}`, hidden: true, onclick }, text);
    return h(
      "div",
      { class: "cf-timer", "data-timer-step": String(step.index), role: "group", "aria-label": "Timer" },
      h(
        "button",
        { class: "cf-timer-start", "data-timer-action": "start", "data-key": "timer-start", onclick: start },
        pixelGlyph(PIXEL_CLOCK),
        h("span", { text: `Start ${minutesLabel(step.minutes)} timer` })
      ),
      h("span", { class: "cf-timer-clock", role: "timer", hidden: true }, pixelGlyph(PIXEL_CLOCK), h("span")),
      control("pause", "Pause", () => pauseTimer()),
      control("restart", "Restart", () => startTimer(step.index, step.minutes, "restart")),
      control("stop", "Stop", () => stopTimer("start"))
    );
  }

  // `focus` names the control to keep keyboard focus on, since the button
  // that was pressed may now be hidden.
  function startTimer(step, minutes, focus) {
    stopTimer();
    try {
      state.audio = state.audio || new AudioContext();
      state.audio.resume?.();
    } catch {}
    state.timer = { step, total: Math.round(minutes * 60), end: Date.now() + minutes * 60000, left: null, up: false, id: setInterval(tickTimer, 250) };
    updateTimers(focus);
  }

  // Pauses, or resumes a paused timer.
  function pauseTimer() {
    const timer = state.timer;
    if (!timer || timer.up) return;
    if (timer.left == null) timer.left = Math.max(0, timer.end - Date.now());
    else {
      timer.end = Date.now() + timer.left;
      timer.left = null;
    }
    updateTimers();
  }

  function stopTimer(focus) {
    if (state.timer) clearInterval(state.timer.id);
    const step = state.timer?.step;
    state.timer = null;
    updateTimers(focus, step);
  }

  function timerLeft() {
    const timer = state.timer;
    if (!timer) return 0;
    const ms = timer.left != null ? timer.left : timer.end - Date.now();
    return Math.max(0, Math.ceil(ms / 1000));
  }

  function tickTimer() {
    const timer = state.timer;
    if (!timer || timer.left != null) return;
    if (!timer.up && timerLeft() === 0) {
      timer.up = true;
      beep();
    }
    updateTimers();
  }

  // Keeps as many digits as the timer started with ("10:00" counts down
  // through "09:59"), so the clock never changes width as it runs.
  function formatClock(seconds, total = seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = String(seconds % 60).padStart(2, "0");
    if (total >= 3600) return `${hours}:${String(minutes).padStart(2, "0")}:${secs}`;
    return `${String(minutes).padStart(String(Math.floor(total / 60)).length, "0")}:${secs}`;
  }

  function updateTimers(focus, focusStep = state.timer?.step) {
    if (!state.shadow) return;
    const timer = state.timer;
    const paused = !!timer && timer.left != null;
    const up = !!timer && timer.up;
    const left = timer ? formatClock(timerLeft(), timer.total) : "";

    state.shadow.querySelectorAll(".cf-timer[data-timer-step]").forEach((box) => {
      const mine = !!timer && timer.step === Number(box.dataset.timerStep);
      box.classList.toggle("is-running", mine && !paused && !up);
      box.classList.toggle("is-paused", mine && paused);
      box.classList.toggle("is-up", mine && up);
      const part = (action) => box.querySelector(`[data-timer-action="${action}"]`);
      part("start").hidden = mine;
      const clock = box.querySelector(".cf-timer-clock");
      clock.hidden = !mine;
      if (mine) clock.lastChild.textContent = up ? "Time's up" : paused ? `${left} · paused` : left;
      part("pause").hidden = !mine || up;
      part("pause").textContent = paused ? "Resume" : "Pause";
      part("restart").hidden = !mine;
      part("stop").hidden = !mine;
      part("stop").textContent = up ? "Dismiss" : "Stop";
      if (focus && Number(box.dataset.timerStep) === focusStep && !box.closest("[inert]")) {
        part(focus)?.focus({ preventScroll: true });
      }
    });

    const pill = state.shadow.querySelector(".cf-timer-pill");
    if (!pill) return;
    pill.hidden = !timer;
    if (!timer) return;
    pill.classList.toggle("is-up", up);
    pill.classList.toggle("is-paused", paused);
    pill.lastChild.textContent = up ? "Time's up" : paused ? `${left} paused` : left;
    pill.title = up ? "Dismiss the timer" : `Timer for step ${timer.step + 1}`;
  }

  function onTimerPill() {
    const timer = state.timer;
    if (!timer) return;
    if (timer.up) stopTimer();
    else if (!state.cooking) enterCook(timer.step);
    else cookJump(timer.step);
  }

  function beep() {
    const ctx = state.audio;
    if (!ctx) return;
    try {
      [0, 0.4, 0.8].forEach((at) => {
        const t = ctx.currentTime + at;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.32);
      });
    } catch {}
  }

  /* ------------------------------------------------------------------ */
  /* Styles (scoped to the shadow root)                                  */
  /* ------------------------------------------------------------------ */

  const STYLES = `
    :host {
      all: initial !important;
      position: fixed !important;
      inset: 0 !important;
      z-index: 2147483647 !important;
      display: block !important;
      --cf-scale: 1;
      /* Warm cream background, tomato-red text */
      --cf-bg: #fbf1ea;
      --cf-fg: #c23a1c;
      /* Faded red means "done" (ticked ingredients, finished steps). Labels
         use full red, which is the lightest red that stays readable. */
      --cf-muted: rgba(194, 58, 28, 0.7);
      --cf-faint: rgba(194, 58, 28, 0.22);
      --cf-tint: rgba(194, 58, 28, 0.06);
      --cf-accent: #c23a1c;
      /* Dark brown from the chef sprite's outline, for the text you read
         while cooking: times, ingredients and steps. */
      --cf-ink: #3d1209;
      --cf-bar: rgba(251, 241, 234, 0.92);
      --cf-strike: rgba(194, 58, 28, 0.5);
      --cf-current: rgba(194, 58, 28, 0.08);
      --cf-shadow: rgba(61, 18, 9, 0.18);
      --cf-font: "Chef Fito Inter", "Inter", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif;
      /* Controls (timer, step buttons, menu): the system's monospaced face. */
      --cf-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
    }

    /* Dark kitchen: the sprite's brown outline becomes the background,
       a lighter tomato keeps the red readable, and cream replaces the ink. */
    :host([data-theme="dark"]) {
      color-scheme: dark;
      --cf-bg: #1f0d07;
      --cf-fg: #f07a5a;
      --cf-muted: rgba(240, 122, 90, 0.7);
      --cf-faint: rgba(240, 122, 90, 0.24);
      --cf-tint: rgba(240, 122, 90, 0.08);
      --cf-accent: #f07a5a;
      --cf-ink: #fbf1ea;
      --cf-bar: rgba(31, 13, 7, 0.92);
      --cf-strike: rgba(240, 122, 90, 0.5);
      --cf-current: rgba(240, 122, 90, 0.12);
      --cf-shadow: rgba(0, 0, 0, 0.5);
    }

    *, *::before, *::after { box-sizing: border-box; }

    .cf-shell {
      position: absolute;
      inset: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      background: var(--cf-bg);
      color: var(--cf-fg);
      font-family: var(--cf-font);
      font-size: 16px;
      line-height: 1.4;
      outline: none;
      text-align: left;
      -webkit-font-smoothing: antialiased;
    }

    .cf-toolbar {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 12px 24px;
      background: var(--cf-bar);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--cf-faint);
    }

    .cf-brand {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }

    /* Pixel art: sizes are whole multiples of the 16px sprite grid. */
    .cf-sprite { display: block; flex-shrink: 0; width: 32px; height: 32px; }
    .cf-sprite-large { width: 64px; height: 64px; }

    .cf-brand-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
      line-height: 1.2;
    }

    .cf-app-name {
      font-size: 15px;
      font-weight: 500;
      text-transform: lowercase;
      white-space: nowrap;
    }

    .cf-source {
      font-size: 13px;
      color: var(--cf-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .cf-source-site { font-weight: 500; }

    .cf-tools {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    .cf-tool {
      font: inherit;
      font-size: 14px;
      color: var(--cf-fg);
      background: transparent;
      border: 1px solid transparent;
      border-radius: 0;
      min-width: 40px;
      height: 40px;
      padding: 0 8px;
      cursor: pointer;
    }
    .cf-tool { display: inline-grid; place-items: center; }
    .cf-size svg { width: 18px; height: 14px; }
    .cf-tool:hover:not([disabled]) { background: var(--cf-faint); }
    .cf-tool[disabled] { opacity: 0.35; cursor: default; }
    .cf-close svg { width: 14px; height: 14px; }
    .cf-menu-button svg { width: 14px; height: 14px; }
    .cf-menu-button[aria-expanded="true"] { background: var(--cf-faint); }

    .cf-menu-wrap { position: relative; }
    .cf-menu {
      position: absolute;
      top: calc(100% + 8px);
      right: 0;
      min-width: 300px;
      max-width: calc(100vw - 32px);
      padding: 8px 16px;
      background: var(--cf-bg);
      border: 1px solid var(--cf-faint);
      box-shadow: 4px 4px 0 var(--cf-shadow);
      display: flex;
      flex-direction: column;
    }
    .cf-menu[hidden] { display: none; }
    .cf-menu-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 8px 0;
    }
    .cf-menu-row + .cf-menu-row { border-top: 1px solid var(--cf-faint); }
    .cf-menu-label {
      font-size: 14px;
      text-transform: lowercase;
      white-space: nowrap;
    }
    .cf-segmented { display: flex; border: 1px solid var(--cf-faint); }
    .cf-segment {
      font: inherit;
      font-size: 14px;
      color: var(--cf-fg);
      background: transparent;
      border: 0;
      border-radius: 0;
      height: 32px;
      padding: 0 12px;
      cursor: pointer;
    }
    .cf-segment:hover { background: var(--cf-tint); }
    .cf-segment[aria-checked="true"] { background: var(--cf-fg); color: var(--cf-bg); }
    .cf-segmented .cf-segment { padding: 0 10px; }
    .cf-adjust {
      margin-left: 10px;
      font-size: 14px;
      font-weight: 400;
      text-transform: none;
      color: var(--cf-muted);
    }
    .cf-adjust[hidden] { display: none; }
    .cf-menu-action {
      font: inherit;
      font-size: 14px;
      text-transform: lowercase;
      color: var(--cf-fg);
      background: transparent;
      border: 1px solid var(--cf-faint);
      border-radius: 0;
      width: 100%;
      height: 36px;
      cursor: pointer;
    }
    .cf-menu-action:hover { background: var(--cf-tint); }
    .cf-stepper { display: flex; align-items: center; gap: 2px; }
    .cf-scale-value {
      min-width: 3.2em;
      text-align: center;
      font-size: 14px;
      font-variant-numeric: tabular-nums;
      color: var(--cf-ink);
    }

    :focus { outline: none; }
    :focus-visible { outline: 2px solid var(--cf-accent); outline-offset: 2px; }

    .cf-card {
      width: 100%;
      max-width: 1200px;
      margin: 0 auto;
      padding: 32px 24px 96px;
      display: flex;
      flex-direction: column;
      gap: 48px;
    }

    .cf-header {
      display: flex;
      flex-direction: column;
      gap: 24px;
    }

    /* When the photo is taller, title and times are centred on it as one
       block (the two 1fr rows share the extra height). When a long title
       makes the text taller, those rows collapse and the photo stays level
       with the top of the title instead of drifting down the page. At equal
       heights both rules give the same layout, so nothing jumps. */
    .cf-header.has-hero {
      display: grid;
      grid-template-columns: minmax(0, 1fr) clamp(180px, 24vw, 300px);
      grid-template-rows: 1fr auto auto 1fr;
      column-gap: 48px;
      row-gap: 0;
    }
    .cf-header.has-hero .cf-hero { grid-column: 2; grid-row: 1 / -1; align-self: start; }
    .cf-header.has-hero .cf-title { grid-column: 1; grid-row: 2; }
    .cf-header.has-hero .cf-meta { grid-column: 1; grid-row: 3; margin-top: 24px; }

    .cf-hero {
      overflow: hidden;
      background: var(--cf-tint);
      aspect-ratio: 4 / 3;
    }
    .cf-hero img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    .cf-title {
      margin: 0;
      font-size: calc(clamp(40px, 5.6vw, 76px) * var(--cf-scale));
      font-weight: 400;
      line-height: 0.98;
      letter-spacing: -0.04em;
      text-transform: lowercase;
      text-wrap: balance;
      /* A word wider than the column (big text on a phone) breaks instead
         of running under the photo. */
      overflow-wrap: break-word;
      hyphens: auto;
    }

    .cf-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 16px 48px;
      margin: 0;
      text-transform: lowercase;
    }
    .cf-meta-item { display: flex; flex-direction: column; gap: 2px; }
    .cf-meta dt { font-size: 15px; }
    .cf-meta dd { margin: 0; font-size: calc(16px * var(--cf-scale)); color: var(--cf-ink); }

    .cf-main {
      display: grid;
      grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
      gap: 80px;
      align-items: start;
    }

    h2 {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      margin: 0 0 16px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--cf-faint);
      font-size: calc(20px * var(--cf-scale));
      font-weight: 500;
      text-transform: lowercase;
      color: var(--cf-fg);
    }

    h3 {
      margin: 32px 0 8px;
      font-size: calc(16px * var(--cf-scale));
      font-weight: 500;
      text-transform: lowercase;
      color: var(--cf-accent);
    }

    .cf-progress { font-size: 15px; font-weight: 400; font-variant-numeric: tabular-nums; }

    .cf-main.is-single { grid-template-columns: minmax(0, 1fr); }

    .cf-subrecipes {
      display: flex;
      flex-direction: column;
      gap: 72px;
    }

    .cf-jump {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: -32px;
    }
    .cf-jump-link {
      font: inherit;
      font-size: 15px;
      text-transform: lowercase;
      color: var(--cf-fg);
      background: transparent;
      border: 1px solid var(--cf-faint);
      border-radius: 0;
      padding: 8px 14px;
      cursor: pointer;
    }
    .cf-jump-link:hover { background: var(--cf-faint); }

    .cf-subrecipe {
      /* Leave room for the sticky toolbar when jumping to a section. */
      scroll-margin-top: 80px;
      padding-top: 32px;
      border-top: 1px solid var(--cf-faint);
    }

    h2.cf-subrecipe-title {
      display: block;
      margin: 0 0 28px;
      padding: 0;
      border: 0;
      font-size: calc(32px * var(--cf-scale));
      font-weight: 400;
      letter-spacing: -0.03em;
      text-transform: lowercase;
      color: var(--cf-accent);
    }

    ul, ol {
      list-style: none;
      margin: 0;
      padding: 0;
      font-size: calc(19px * var(--cf-scale));
      line-height: 1.4;
    }

    .cf-ingredients li { padding: 10px 0; }

    .cf-ingredient {
      display: flex;
      align-items: flex-start;
      gap: 14px;
      cursor: pointer;
      position: relative;
    }
    .cf-ingredient input {
      position: absolute;
      opacity: 0;
      width: 1px;
      height: 1px;
      margin: 0;
    }
    .cf-check {
      flex-shrink: 0;
      width: 1.3em;
      height: 1.3em;
      /* Top of the line box: centres the box on the text's capitals. */
      margin-top: 0;
      border: 2px solid var(--cf-fg);
      border-radius: 0;
      display: grid;
      place-items: center;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    /* Fixed at 2px per pixel so the glyph stays crisp at every text size. */
    .cf-check svg {
      width: 14px;
      height: 10px;
      color: var(--cf-bg);
      opacity: 0;
    }
    .cf-ingredient input:checked + .cf-check { background: var(--cf-fg); border-color: var(--cf-fg); }
    .cf-ingredient input:checked + .cf-check svg { opacity: 1; }
    .cf-ingredient input:focus-visible + .cf-check { outline: 2px solid var(--cf-accent); outline-offset: 2px; }

    .cf-ingredient-text { color: var(--cf-ink); }

    /* Used-up ingredients are struck through; finished steps just fade, so
       long steps don't turn into a block of crossed-out lines. */
    .cf-steps li.is-done { color: var(--cf-muted); }
    .is-done .cf-ingredient-text {
      color: var(--cf-muted);
      text-decoration: line-through;
      text-decoration-thickness: 1px;
      text-decoration-color: var(--cf-strike);
    }

    .cf-steps { counter-reset: cf-step; }
    .cf-steps li {
      counter-increment: cf-step;
      position: relative;
      padding: 18px 12px 18px 3em;
      margin: 0 -12px;
      border-radius: 0;
      color: var(--cf-ink);
      transition: background 0.12s ease, color 0.12s ease;
    }
    .cf-steps li + li { border-top: 1px solid var(--cf-faint); }
    .cf-steps li::before {
      content: counter(cf-step) ".";
      position: absolute;
      left: 12px;
      top: 18px;
      width: 1.8em;
      text-align: right;
      font-weight: 400;
      font-variant-numeric: tabular-nums;
    }
    .cf-steps li.is-current {
      background: var(--cf-current);
      box-shadow: inset 4px 0 0 var(--cf-accent);
    }
    /* Step numbers stay red; finished ones fade with their step. */
    .cf-steps li:not(.is-done)::before { color: var(--cf-accent); }

    .cf-hint, .cf-empty, .cf-muted {
      font-size: 15px;
      margin: 0 0 8px;
    }

    .cf-nothing {
      font-size: calc(18px * var(--cf-scale));
      line-height: 1.5;
      max-width: 40em;
    }
    .cf-nothing p { margin: 0 0 12px; }
    .cf-nothing .cf-sprite { margin-bottom: 24px; }

    .cf-finish {
      display: flex;
      align-items: center;
      gap: 20px;
      padding-top: 32px;
      border-top: 1px solid var(--cf-faint);
      font-size: calc(24px * var(--cf-scale));
      text-transform: lowercase;
    }
    .cf-finish[hidden] { display: none; }
    .cf-finish p { margin: 0; }

    @media (max-width: 900px) {
      .cf-main { grid-template-columns: minmax(0, 1fr); gap: 48px; }
    }

    /* Start cooking: under the title and times. */
    .cf-start {
      font: inherit;
      font-size: calc(17px * var(--cf-scale));
      font-weight: 500;
      text-transform: lowercase;
      color: var(--cf-bg);
      background: var(--cf-fg);
      border: 0;
      border-radius: 0;
      min-height: 48px;
      padding: 0 20px;
      display: inline-flex;
      align-items: center;
      gap: 14px;
      align-self: flex-start;
      cursor: pointer;
      box-shadow: 4px 4px 0 var(--cf-shadow);
    }
    .cf-start:hover { opacity: 0.92; }
    .cf-header.has-hero { grid-template-rows: 1fr auto auto auto 1fr; }
    .cf-header.has-hero .cf-start { grid-column: 1; grid-row: 4; justify-self: start; margin-top: 32px; }

    /* Arrows: 2px per pixel. */
    .cf-arrow-x { width: 8px; height: 14px; flex-shrink: 0; }
    .cf-arrow-y { width: 14px; height: 8px; flex-shrink: 0; }

    /* Cooking mode: the toolbar trades the brand for a way back. */
    .cf-tool.cf-back {
      display: none;
      gap: 10px;
      padding: 0 14px 0 10px;
      border-color: var(--cf-faint);
      text-transform: lowercase;
      font-size: 15px;
      flex-shrink: 0;
    }
    .cf-cook-title {
      display: none;
      flex-direction: column;
      min-width: 0;
      line-height: 1.2;
    }
    .cf-cook-name, .cf-cook-site { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cf-cook-name { font-size: 15px; color: var(--cf-ink); text-transform: lowercase; }
    .cf-cook-site { font-size: 13px; font-weight: 500; color: var(--cf-muted); }
    .is-cooking .cf-tool.cf-back { display: inline-flex; align-items: center; }
    .is-cooking .cf-cook-title { display: flex; }
    .is-cooking .cf-brand-chef, .is-cooking .cf-brand-text { display: none; }

    .cf-tool.cf-timer-pill { display: inline-flex; align-items: center; gap: 8px; margin-right: 8px; border-color: var(--cf-fg); font-variant-numeric: tabular-nums; }
    .cf-tool.cf-timer-pill[hidden] { display: none; }
    .cf-timer-pill svg, .cf-timer svg { width: 14px; height: 14px; flex-shrink: 0; }
    .cf-timer-pill.is-up, .cf-timer.is-up .cf-timer-clock { animation: cf-blink 1s steps(2, start) infinite; }
    @keyframes cf-blink { 50% { opacity: 0.45; } }

    .cf-cook { display: none; outline: none; }
    .cf-shell.is-cooking { display: flex; flex-direction: column; overflow: hidden; }
    .cf-shell.is-cooking > .cf-card { display: none; }
    .cf-shell.is-cooking > .cf-cook { display: flex; flex-direction: column; flex: 1; min-height: 0; }

    .cf-cook-label {
      margin: 0;
      font-size: 15px;
      font-weight: 500;
      text-transform: lowercase;
      color: var(--cf-accent);
    }
    .cf-cook-text {
      margin: 0;
      max-width: 34em;
      color: var(--cf-ink);
      font-size: calc(clamp(24px, 2.5vw, 34px) * var(--cf-scale));
      line-height: 1.35;
      letter-spacing: -0.015em;
      text-wrap: pretty;
      overflow-wrap: break-word;
    }
    .cf-cook-ing { font-size: calc(18px * var(--cf-scale)); line-height: 1.4; }

    .cf-cook-nav, .cf-timer-start, .cf-timer-btn {
      font: inherit;
      font-size: 15px;
      text-transform: lowercase;
      color: var(--cf-fg);
      background: transparent;
      border: 1px solid var(--cf-faint);
      border-radius: 0;
      min-width: 44px;
      min-height: 44px;
      padding: 0 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      white-space: nowrap;
      cursor: pointer;
    }
    .cf-cook-nav:hover:not([disabled]), .cf-timer-start:hover, .cf-timer-btn:hover { background: var(--cf-tint); }
    .cf-cook-nav[disabled] { opacity: 0.3; cursor: default; }
    .cf-cook-nav.is-next { background: var(--cf-fg); border-color: var(--cf-fg); color: var(--cf-bg); }
    .cf-cook-nav.is-next:hover:not([disabled]) { background: var(--cf-fg); opacity: 0.9; }
    /* Timer: a start button, or the time left with its controls. */
    .cf-timer { display: flex; flex-wrap: wrap; align-items: stretch; gap: 8px; }
    .cf-timer [hidden] { display: none; }
    .cf-timer-start { border-color: var(--cf-fg); }
    .cf-timer-clock {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      padding: 0 16px;
      font-size: 17px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      color: var(--cf-bg);
      background: var(--cf-fg);
      border: 1px solid var(--cf-fg);
    }
    /* Pause, restart and stop show when you point at the timer or tab to
       them. They keep their space, so nothing shifts as they appear. Touch
       screens can't hover, so they always show there, and so do restart and
       dismiss once time's up. */
    @media (hover: hover) {
      .cf-timer-btn { opacity: 0; transition: opacity 0.15s ease; }
      .cf-timer:hover .cf-timer-btn,
      .cf-timer:focus-within .cf-timer-btn,
      .cf-timer.is-up .cf-timer-btn { opacity: 1; }
    }
    /* Paused: outlined, so it reads as stopped at a glance. */
    .cf-timer.is-paused .cf-timer-clock { color: var(--cf-fg); background: transparent; }
    .cf-tool.cf-timer-pill.is-paused { opacity: 0.7; }
    /* Controls in the monospaced face: the timer, the step buttons, start
       cooking, the way back, the toolbar text and the settings menu (its
       buttons inherit). A
       monospaced face looks bigger, so these sit a size smaller. */
    .cf-timer-start, .cf-timer-btn, .cf-timer-clock, .cf-tool.cf-timer-pill,
    .cf-cook-nav, .cf-tool.cf-back, .cf-start, .cf-menu {
      font-family: var(--cf-mono);
      font-size: 14px;
      letter-spacing: 0;
    }
    .cf-timer-clock { font-size: 16px; }
    .cf-start { font-size: calc(15px * var(--cf-scale)); }
    .cf-menu { min-width: 340px; }
    /* The toolbar's text too: who's cooking, or the recipe and its site. */
    .cf-brand-text, .cf-cook-title { font-family: var(--cf-mono); letter-spacing: 0; }
    .cf-app-name, .cf-cook-name { font-size: 14px; }
    /* The monospaced face has no bolder weight, so the name stands out by
       colour instead: brown ink, like the recipe name in cooking mode. */
    .cf-app-name { color: var(--cf-ink); }
    .cf-source, .cf-cook-site { font-size: 12px; }
    .cf-menu .cf-segment, .cf-menu-label { white-space: nowrap; }

    /* The step, with the ingredients it uses beside it. */
    .cf-cook-line { flex: none; height: 3px; background: var(--cf-faint); }
    .cf-cook-line span { display: block; height: 100%; background: var(--cf-fg); transition: width 0.3s ease; }
    .cf-cook-scroll { flex: 1; min-height: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; display: flex; }
    .cf-cook-card {
      width: 100%;
      max-width: 1040px;
      margin: auto;
      padding: 40px 24px;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 28px;
    }
    /* All steps share one grid cell, so the box keeps the longest step's
       height. The step you leave fades out towards one side first, then
       the next slides in from the other (one after the other, so the two
       texts never overlap). */
    .cf-cook-stack { align-self: stretch; display: grid; }
    .cf-cook-slide {
      grid-area: 1 / 1;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 28px;
      visibility: hidden;
      opacity: 0;
      transition: opacity 0.12s ease-in, transform 0.12s ease-in, visibility 0s linear 0.12s;
    }
    .cf-cook-slide.is-before { transform: translateX(-32px); }
    .cf-cook-slide.is-after { transform: translateX(32px); }
    .cf-cook-slide.is-current {
      visibility: visible;
      opacity: 1;
      transform: none;
      transition: opacity 0.2s ease-out 0.12s, transform 0.28s cubic-bezier(0.2, 0.7, 0.2, 1) 0.12s, visibility 0s;
    }
    .cf-cook-beside {
      align-self: stretch;
      display: grid;
      grid-template-columns: minmax(0, 1.7fr) minmax(220px, 1fr);
      gap: clamp(24px, 4vw, 56px);
      align-items: start;
    }
    .cf-cook-beside.is-alone { grid-template-columns: minmax(0, 1fr); }
    .cf-cook-beside-step { display: flex; flex-direction: column; align-items: flex-start; gap: 28px; }
    .cf-cook-need {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-left: clamp(16px, 2vw, 28px);
      border-left: 1px solid var(--cf-faint);
    }
    .cf-cook-need .cf-cook-ing { padding: 6px 0; }
    .cf-cook-bar {
      flex: none;
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
      gap: 12px;
      padding: 12px 24px;
      border-top: 1px solid var(--cf-faint);
    }
    .cf-cook-bar > :first-child { justify-self: start; }
    .cf-cook-bar > :last-child { justify-self: end; }
    .cf-cook-count { font-size: 15px; color: var(--cf-ink); font-variant-numeric: tabular-nums; }

    /* Finished */
    .cf-cook-done {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 24px;
      padding: 24px;
      text-align: center;
    }
    .cf-cook-done-title {
      margin: 0;
      font-size: calc(40px * var(--cf-scale));
      letter-spacing: -0.03em;
      text-transform: lowercase;
    }
    .cf-cook-done-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }

    @media (max-width: 760px) {
      .cf-cook-beside { grid-template-columns: minmax(0, 1fr); gap: 24px; }
      .cf-cook-need { padding: 16px 0 0; border-left: 0; border-top: 1px solid var(--cf-faint); }
    }

    @media (max-width: 600px) {
      .cf-toolbar { padding: 8px 16px; }
      .cf-card { padding: 20px 16px 64px; gap: 32px; }
      /* The title is already the biggest text, so on phones it stays at
         40px: any bigger and a long word no longer fits beside the
         thumbnail. The text size setting still scales everything else. */
      .cf-title { font-size: 40px; }
      /* Thumbnail beside the title only; the times use the full width. */
      .cf-header.has-hero { grid-template-columns: minmax(0, 1fr) 96px; grid-template-rows: auto auto; column-gap: 16px; }
      .cf-header.has-hero .cf-hero { grid-row: 1; align-self: start; }
      .cf-header.has-hero .cf-title { grid-row: 1; align-self: center; }
      .cf-header.has-hero .cf-meta { grid-column: 1 / -1; grid-row: 2; }
      .cf-header.has-hero { grid-template-rows: auto auto auto; }
      .cf-header.has-hero .cf-start { grid-column: 1 / -1; grid-row: 3; margin-top: 24px; }
      .cf-tool.cf-timer-pill { margin-right: 4px; }
      /* The menu spans the toolbar (which it then sits under) instead of
         hanging off its button, so it can't run off a narrow screen. */
      .cf-menu-wrap { position: static; }
      .cf-menu { left: 16px; right: 16px; top: calc(100% + 4px); min-width: 0; }
      .cf-menu .cf-segmented .cf-segment { padding: 0 7px; }
      .cf-cook-card { padding: 24px 16px; }
      .cf-cook-bar { padding: 10px 16px; }
      .cf-cook-bar .cf-cook-nav { padding: 0 12px; }
    }

    /* Print: just the recipe, in the light palette, without the toolbar
       buttons or "current step" highlight. */
    @media print {
      :host { position: static !important; inset: auto !important; }
      :host([data-theme="dark"]) {
        --cf-bg: #fbf1ea;
        --cf-fg: #c23a1c;
        --cf-muted: rgba(194, 58, 28, 0.7);
        --cf-faint: rgba(194, 58, 28, 0.22);
        --cf-tint: rgba(194, 58, 28, 0.06);
        --cf-accent: #c23a1c;
        --cf-ink: #3d1209;
        --cf-strike: rgba(194, 58, 28, 0.5);
      }
      .cf-shell { position: static; overflow: visible; background: none; }
      .cf-toolbar { position: static; background: none; backdrop-filter: none; padding: 0 0 12px; }
      .cf-tools, .cf-jump, .cf-finish, .cf-progress { display: none !important; }
      /* Printing from cooking mode prints the whole recipe. */
      .cf-cook, .cf-back, .cf-cook-title, .cf-start { display: none !important; }
      .cf-shell.is-cooking { display: block; }
      .cf-shell.is-cooking > .cf-card { display: flex; }
      .is-cooking .cf-brand-chef { display: block !important; }
      .is-cooking .cf-brand-text { display: flex !important; }
      .cf-card { padding: 24px 0 0; gap: 32px; }
      .cf-steps li.is-current { background: none; box-shadow: none; }
      li, h2, h3 { break-inside: avoid; }
      h2, h3 { break-after: avoid; }
    }

    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; animation: none !important; }
    }
  `;

  function recipeShape(recipe) {
    const count = (groups, key) => groups.map((g) => g[key].length).join(",");
    return `${count(recipe.ingredientGroups, "items")}|${count(recipe.stepGroups, "steps")}`;
  }

  function getState() {
    return {
      url: state.url,
      shape: state.shape,
      checkedIngredients: Array.from(state.checkedIngredients),
      doneSteps: Array.from(state.doneSteps),
      scale: state.scale,
      theme: state.theme,
      factor: state.url === location.href ? state.factor : 1,
      units: state.units,
      keepAwake: state.keepAwake
    };
  }

  // Which of `ingredients` a step uses, and how many minutes it names (tests).
  function cookMatch(stepText, ingredients) {
    const items = ingredients.map((text, index) => ({ index, text, keys: ingredientKeys(text) }));
    return { ingredients: matchStep(stepText, items).map((item) => item.text), minutes: stepMinutes(stepText) };
  }

  window.__chefFito = { toggle, open, close, getState, transformQuantities, cookMatch };
  // Clicking while the overlay is open closes it; otherwise open it.
  if (!wasOpen) open();
})();
