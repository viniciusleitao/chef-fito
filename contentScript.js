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

  // ISO 8601 durations like "PT1H30M", "P0DT0H45M", "PT90M".
  function formatDuration(value) {
    if (!value) return "";
    const str = String(value).trim();
    const match = str.match(
      /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i
    );
    if (!match) return cleanText(str);

    const [, d = 0, h = 0, m = 0, s = 0] = match;
    const totalMinutes = Math.round(Number(d) * 1440 + Number(h) * 60 + Number(m) + Number(s) / 60);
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
      chrome.storage.local.get(["scale"], (data) => {
        if (chrome.runtime.lastError || !state.active) return;
        if (typeof data?.scale === "number") applyScale(data.scale, false);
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
    }
    if (persist) savePref("scale", state.scale);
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
    for (const child of children.flat()) {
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
      [
        "....OOOOOOOO....",
        "..OOWWWWWWWWOO..",
        ".OWWWWWWWWWWWSO.",
        ".OWWWWWWWWWWWSO.",
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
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
        ".OSWWWWWWWWWSSO.",
        "..OSSWWWWWWSSO..",
        "...ORRRRRRRRO...",
        "...OsSSSSSSsO...",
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
      if (state.url !== location.href || state.shape !== shape) {
        state.checkedIngredients.clear();
        state.doneSteps.clear();
      }
      state.url = location.href;
      state.shape = shape;
      state.recipe = recipe;
    }

    const root = document.createElement(ROOT_TAG);
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Chef Fito");
    root.style.setProperty("--cf-scale", String(state.scale));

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
    updateProgress();
    startChefAnimation(shadow.querySelector(".cf-brand-chef"));

    window.addEventListener("keydown", onKeyDown, true);

    // Focus the panel itself: keyboard scrolling works straight away and no
    // focus ring appears on a button nobody pressed.
    shadow.querySelector(".cf-shell").focus({ preventScroll: true });
    loadPrefs();
  }

  function close() {
    if (!state.active) return;
    state.active = false;
    stopChefAnimation();

    window.removeEventListener("keydown", onKeyDown, true);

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
      close();
      return;
    }

    // Keep keyboard focus inside the overlay.
    if (event.key === "Tab") {
      const focusables = Array.from(
        state.shadow.querySelectorAll("button:not([disabled]), input, [tabindex='0']")
      );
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
          {
            class: "cf-tool cf-size",
            "data-action": "smaller",
            "aria-label": "Smaller text",
            title: "Smaller text",
            onclick: () => applyScale(state.scale - SCALE_STEP)
          },
          pixelGlyph(PIXEL_SMALLER)
        ),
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
              h("div", { class: "cf-meta-item" }, h("dt", { text: label }), h("dd", { text: value }))
            )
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
      h("div", { class: "cf-card" }, header, main, finish)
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
      h("h2", { id: headingId }, "Ingredients", progressBadge("ingredients", startIndex, total))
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
        const checked = state.checkedIngredients.has(index);
        return h(
          "li",
          { class: checked ? "is-done" : null },
          h(
            "label",
            { class: "cf-ingredient" },
            h("input", {
              type: "checkbox",
              checked,
              onchange: (e) => {
                if (e.currentTarget.checked) state.checkedIngredients.add(index);
                else state.checkedIngredients.delete(index);
                e.currentTarget.closest("li").classList.toggle("is-done", e.currentTarget.checked);
                updateProgress();
              }
            }),
            h("span", { class: "cf-check", "aria-hidden": "true" }, pixelGlyph(PIXEL_CHECK)),
            h("span", { class: "cf-ingredient-text", text })
          )
        );
      })
    );
  }

  function renderSteps(groups, startIndex) {
    const total = groups.reduce((n, g) => n + g.steps.length, 0);
    const headingId = `cf-steps-${startIndex}`;
    const section = h(
      "section",
      { class: "cf-steps", "aria-labelledby": headingId },
      h("h2", { id: headingId }, "Method", progressBadge("steps", startIndex, total))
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
          group.steps.map((text) => {
            const index = stepIndex++;
            const li = h("li", {
              class: state.doneSteps.has(index) ? "is-done" : null,
              tabindex: "0",
              role: "button",
              "aria-pressed": String(state.doneSteps.has(index)),
              "data-index": String(index),
              text
            });
            const toggleStep = () => {
              const done = !state.doneSteps.has(index);
              if (done) state.doneSteps.add(index);
              else state.doneSteps.delete(index);
              li.classList.toggle("is-done", done);
              li.setAttribute("aria-pressed", String(done));
              updateProgress();
            };
            li.addEventListener("click", toggleStep);
            li.addEventListener("keydown", (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggleStep();
              }
            });
            return li;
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

    const finish = state.shadow.querySelector(".cf-finish");
    if (finish) {
      const steps = Array.from(state.shadow.querySelectorAll(".cf-steps li[data-index]"));
      finish.hidden = !steps.every((li) => state.doneSteps.has(Number(li.dataset.index)));
    }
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
      --cf-font: "Chef Fito Inter", "Inter", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif;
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
      background: rgba(251, 241, 234, 0.92);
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
      text-decoration-color: rgba(194, 58, 28, 0.5);
    }

    .cf-steps { counter-reset: cf-step; }
    .cf-steps li {
      counter-increment: cf-step;
      position: relative;
      padding: 18px 12px 18px 3em;
      margin: 0 -12px;
      border-radius: 0;
      cursor: pointer;
      color: var(--cf-ink);
      transition: background 0.12s ease, color 0.12s ease;
    }
    .cf-steps li + li { border-top: 1px solid var(--cf-faint); }
    .cf-steps li:hover { background: var(--cf-tint); }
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
      background: rgba(194, 58, 28, 0.08);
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

    @media (max-width: 600px) {
      .cf-toolbar { padding: 8px 16px; }
      .cf-card { padding: 20px 16px 64px; gap: 32px; }
      /* The title is already the biggest text, so on phones it stays at
         40px: any bigger and a long word no longer fits beside the
         thumbnail. A+ still scales everything else. */
      .cf-title { font-size: 40px; }
      /* Thumbnail beside the title only; the times use the full width. */
      .cf-header.has-hero { grid-template-columns: minmax(0, 1fr) 96px; grid-template-rows: auto auto; column-gap: 16px; }
      .cf-header.has-hero .cf-hero { grid-row: 1; align-self: start; }
      .cf-header.has-hero .cf-title { grid-row: 1; align-self: center; }
      .cf-header.has-hero .cf-meta { grid-column: 1 / -1; grid-row: 2; }
    }

    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; }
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
      scale: state.scale
    };
  }

  window.__chefFito = { toggle, open, close, getState };
  // Clicking while the overlay is open closes it; otherwise open it.
  if (!wasOpen) open();
})();
