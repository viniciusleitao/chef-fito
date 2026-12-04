(() => {
  const OVERLAY_ID = "chefs-mode-overlay-root";
  let chefsModeActive = false;
  let previousHtmlOverflow = "";
  let previousBodyOverflow = "";

  const FONT_LINK_ID = "chefs-mode-fonts";
  const FONT_URL =
    "https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600&display=swap";

  const CHEFS_MODE_STYLES = `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
      }

      *, *::before, *::after { box-sizing: border-box; }

      /* =========================================================
         Design tokens
         ========================================================= */

      /* Type + shape: light grotesk, lowercase labels,
         square corners */
      .cm-app {
        --font-display: "Inter", "Helvetica Neue", Helvetica, Arial, sans-serif;
        --font-body: "Inter", "Helvetica Neue", Helvetica, Arial, sans-serif;
        --font-label: "Inter", "Helvetica Neue", Helvetica, Arial, sans-serif;

        --title-size: clamp(40px, 5.6vw, 76px);
        --title-weight: 400;
        --title-leading: 0.98;
        --title-tracking: -0.04em;
        --title-case: lowercase;

        --label-size: 16px;
        --label-weight: 400;
        --label-tracking: 0;
        --label-case: lowercase;

        --meta-value-size: 16px;
        --body-size: 19px;
        --body-leading: 1.4;
        --num-weight: 400;

        --radius-image: 0;
        --radius-check: 0;
                --border-w: 1px;
      }

      /* Colors: warm cream background, tomato-red text */
      .cm-app {
        --bg: #fbf1ea;
        --ink: #c23a1c;
        --muted: rgba(194, 58, 28, 0.7);
        --line: rgba(194, 58, 28, 0.28);
        --accent: #c23a1c;
        --accent-ink: #fbf1ea;
        --image-bg: rgba(194, 58, 28, 0.08);
      }

      /* =========================================================
         Layout
         ========================================================= */
      .cm-app {
        position: fixed;
        inset: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        background: var(--bg);
        color: var(--ink);
        font-family: var(--font-body);
        font-size: var(--body-size);
        line-height: var(--body-leading);
        -webkit-font-smoothing: antialiased;
        transition: background-color 0.3s ease, color 0.3s ease;
      }

      .cm-page {
        width: 100%;
        max-width: 1200px;
        margin: 0 auto;
        padding: 20px 24px 96px;
        display: flex;
        flex-direction: column;
        gap: 48px;
      }

      /* Top bar */
      .cm-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }

      .cm-brand,
      .cm-label {
        margin: 0;
        font-family: var(--font-label);
        font-size: var(--label-size);
        font-weight: var(--label-weight);
        letter-spacing: var(--label-tracking);
        text-transform: var(--label-case);
      }

      .cm-label { color: var(--muted); }

      .cm-close:focus-visible {
        outline: 2px solid var(--ink);
        outline-offset: 2px;
      }

      .cm-close {
        all: unset;
        cursor: pointer;
        width: 40px;
        height: 40px;
        display: grid;
        place-items: center;
        color: var(--ink);
        transition: transform 0.15s ease;
      }

      .cm-close:hover { transform: rotate(90deg); }
      .cm-close svg { width: 20px; height: 20px; }

      /* Hero image */
      .cm-image {
        margin: 0;
        width: 100%;
        max-height: 420px;
        aspect-ratio: 16 / 7;
        overflow: hidden;
        border-radius: var(--radius-image);
        background: var(--image-bg);
      }

      .cm-image img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }

      /* Header */
      .cm-header {
        display: flex;
        flex-direction: column;
        gap: 20px;
      }

      .cm-title {
        margin: 0;
        font-family: var(--font-display);
        font-size: var(--title-size);
        font-weight: var(--title-weight);
        line-height: var(--title-leading);
        letter-spacing: var(--title-tracking);
        text-transform: var(--title-case);
        text-wrap: balance;
      }

      .cm-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 12px 48px;
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .cm-meta li {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .cm-meta-value {
        font-size: var(--meta-value-size);
        line-height: 1.3;
      }

      /* Ingredients + method */
      .cm-main {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 80px;
      }

      .cm-ingredients { grid-column: span 2; }
      .cm-steps { grid-column: span 3; }

      .cm-section-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        padding-bottom: 12px;
        margin-bottom: 16px;
        border-bottom: var(--border-w) solid var(--line);
      }

      .cm-section-head h2 { color: var(--ink); }
      .cm-count { font-variant-numeric: tabular-nums; }

      .cm-ingredients ul,
      .cm-steps ol {
        list-style: none;
        margin: 0;
        padding: 0;
      }

      .cm-ingredients li { padding: 10px 0; }

      .cm-ingredient {
        display: flex;
        align-items: flex-start;
        gap: 14px;
        cursor: pointer;
        position: relative;
      }

      .cm-ingredient input {
        position: absolute;
        opacity: 0;
        width: 1px;
        height: 1px;
        margin: 0;
      }

      .cm-check {
        flex-shrink: 0;
        width: 22px;
        height: 22px;
        margin-top: calc((1em * var(--body-leading) - 22px) / 2);
        border: 2px solid var(--ink);
        border-radius: var(--radius-check);
        display: grid;
        place-items: center;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }

      .cm-check svg {
        width: 13px;
        height: 13px;
        color: var(--accent-ink);
        opacity: 0;
        transform: scale(0.6);
        transition: opacity 0.15s ease, transform 0.15s ease;
      }

      .cm-ingredient input:checked + .cm-check {
        background: var(--accent);
        border-color: var(--ink);
      }

      .cm-ingredient input:checked + .cm-check svg {
        opacity: 1;
        transform: scale(1);
      }

      .cm-ingredient input:focus-visible + .cm-check {
        outline: 2px solid var(--ink);
        outline-offset: 2px;
      }

      .cm-ingredient-text { flex: 1; transition: opacity 0.2s ease; }

      .cm-ingredient input:checked ~ .cm-ingredient-text {
        opacity: 0.5;
        text-decoration: line-through;
        text-decoration-thickness: 1px;
      }

      .cm-step {
        display: grid;
        grid-template-columns: 32px minmax(0, 1fr);
        column-gap: 12px;
        padding: 4px 0 22px;
        cursor: pointer;
        transition: opacity 0.2s ease;
      }

      .cm-step + .cm-step { padding-top: 22px; border-top: var(--border-w) solid var(--line); }
      .cm-step p { margin: 0; }
      .cm-step.is-done { opacity: 0.5; }
      .cm-step.is-done p {
        text-decoration: line-through;
        text-decoration-thickness: 1px;
      }

      .cm-step-num {
        font-family: var(--font-label);
        font-weight: var(--num-weight);
        font-variant-numeric: tabular-nums;
        text-align: right;
      }

      .cm-empty { margin: 0; opacity: 0.7; }

      @media (max-width: 900px) {
        .cm-main { grid-template-columns: minmax(0, 1fr); gap: 40px; }
        .cm-ingredients, .cm-steps { grid-column: auto; }
      }

      @media (max-width: 600px) {
        .cm-page { padding: 12px 16px 64px; gap: 32px; }
        .cm-image { aspect-ratio: 4 / 3; }
        .cm-meta { gap: 12px 28px; }
        .cm-brand { display: none; }
      }

      @media (prefers-reduced-motion: reduce) {
        * { transition: none !important; }
      }
  `;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === "TOGGLE_CHEFS_MODE") {
      if (!chefsModeActive) {
        const recipe = extractRecipe();
        showOverlay(recipe);
        chefsModeActive = true;
        sendResponse({ status: "shown" });
      } else {
        removeOverlay();
        chefsModeActive = false;
        sendResponse({ status: "hidden" });
      }
    }
    // Keep the message channel open if we use async in the future
    return true;
  });

  function extractRecipe() {
    const fromSchema = trySchemaOrgRecipe();
    if (fromSchema) {
      fromSchema.title = toTitleCase(fromSchema.title || "Recipe");
      return fromSchema;
    }

    const ingredients = extractIngredientsFallback();
    const steps = extractStepsFallback();
    const image = findMainImageFallback();
    const rawTitle = document.querySelector("h1")?.innerText?.trim() || document.title || "Recipe";

    return {
      title: toTitleCase(rawTitle),
      ingredients,
      steps,
      image,
      meta: extractMetaFallback()
    };
  }

  function trySchemaOrgRecipe() {
    try {
      const scripts = Array.from(
        document.querySelectorAll('script[type="application/ld+json"]')
      );

      for (const script of scripts) {
        let json;
        try {
          json = JSON.parse(script.textContent || "{}");
        } catch {
          continue;
        }

        const candidates = Array.isArray(json) ? json : [json];
        for (const node of candidates) {
          if (!node) continue;
          const type = node["@type"] || node.type;

          if (
            type === "Recipe" ||
            (Array.isArray(type) && type.includes("Recipe"))
          ) {
            const title =
              node.name ||
              document.querySelector("h1")?.innerText?.trim() ||
              document.title ||
              "Recipe";

            let ingredients = [];
            if (Array.isArray(node.recipeIngredient)) {
              ingredients = node.recipeIngredient.map((i) =>
                typeof i === "string" ? i.trim() : ""
              ).filter(Boolean);
            }

            let steps = [];
            if (Array.isArray(node.recipeInstructions)) {
              for (const step of node.recipeInstructions) {
                if (typeof step === "string") {
                  steps.push(step.trim());
                } else if (step && typeof step === "object") {
                  if (typeof step.text === "string") {
                    steps.push(step.text.trim());
                  } else if (Array.isArray(step.itemListElement)) {
                    step.itemListElement.forEach((s) => {
                      if (typeof s === "string") {
                        steps.push(s.trim());
                      } else if (s && typeof s === "object" && typeof s.text === "string") {
                        steps.push(s.text.trim());
                      }
                    });
                  }
                }
              }
            } else if (typeof node.recipeInstructions === "string") {
              steps = node.recipeInstructions
                .split(/\r?\n+/)
                .map((s) => s.trim())
                .filter(Boolean);
            }

            let imageUrl = null;
            if (typeof node.image === "string") {
              imageUrl = node.image;
            } else if (Array.isArray(node.image) && node.image.length > 0) {
              imageUrl =
                typeof node.image[0] === "string"
                  ? node.image[0]
                  : node.image[0].url || null;
            } else if (node.image && typeof node.image === "object") {
              imageUrl = node.image.url || null;
            }

            const meta = extractMetaFromSchema(node);

            return {
              title,
              ingredients,
              steps,
              image: imageUrl,
              meta
            };
          }
        }
      }
    } catch {
      // Ignore schema extraction failures; we'll fall back to heuristics.
    }

    return null;
  }

  function extractIngredientsFallback() {
    const ingredients = new Set();

    // Common microdata / schema usage
    document
      .querySelectorAll("[itemprop='recipeIngredient'], [itemprop='ingredients']")
      .forEach((el) => {
        const text = el.innerText || el.textContent || "";
        if (text.trim()) ingredients.add(text.trim());
      });

    if (ingredients.size > 0) {
      return Array.from(ingredients);
    }

    // Heading-based heuristic: multiple languages
    const ingredientTerms = ["ingredients", "ingredientes", "ingredient", "ingrediente"];
    let heading = null;
    for (const term of ingredientTerms) {
      heading = findHeadingLike(term);
      if (heading) break;
    }
    if (heading) {
      collectIngredientsFromHeading(heading, ingredients);
    }

    // Class-based fallback for ingredients
    if (ingredients.size === 0) {
      const ingSelectors = [
        "[class*='ingredient'] li",
        "[class*='ingrediente'] li",
        ".recipe-ingredients li",
        "[data-testid*='ingredient'] li"
      ];
      for (const sel of ingSelectors) {
        try {
          document.querySelectorAll(sel).forEach((el) => {
            const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
            if (text.length > 2) ingredients.add(text);
          });
          if (ingredients.size > 0) break;
        } catch (_) {}
      }
    }

    // Last resort: longest ul in main content (ingredients are often in ul, steps in ol)
    if (ingredients.size === 0) {
      const main = document.querySelector("main, [role='main'], article, .content, #content");
      const root = main || document.body;
      const uls = root.querySelectorAll("ul");
      let best = [];
      for (const ul of uls) {
        if (ul.closest("nav, footer, header, [role='navigation']")) continue;
        const items = Array.from(ul.querySelectorAll(":scope > li"))
          .map((li) => (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim())
          .filter((t) => t.length > 3 && t.length < 300);
        if (items.length >= 2 && items.length > best.length) best = items;
      }
      best.forEach((t) => ingredients.add(t));
    }

    return Array.from(ingredients);
  }

  function collectIngredientsFromHeading(heading, ingredients) {
    let cur = heading.nextElementSibling;
    let seen = 0;
    while (cur && seen < 15) {
      if (cur.matches("ul, ol")) {
        cur.querySelectorAll("li").forEach((li) => {
          const text = (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim();
          if (text) ingredients.add(text);
        });
        return;
      }
      const list = cur.querySelector("ul, ol");
      if (list) {
        list.querySelectorAll("li").forEach((li) => {
          const text = (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim();
          if (text) ingredients.add(text);
        });
        return;
      }
      cur = cur.nextElementSibling;
      seen++;
    }
    // No list in next siblings: look in same section/container (prefer ul for ingredients)
    const container = heading.closest("section, article, div[class]");
    if (container) {
      const list = container.querySelector("ul") || container.querySelector("ol");
      if (list && !list.contains(heading)) {
        list.querySelectorAll("li").forEach((li) => {
          const text = (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim();
          if (text.length > 2) ingredients.add(text);
        });
      }
    }
  }

  function extractStepsFallback() {
    const steps = new Set();

    // Common microdata / schema usage
    document
      .querySelectorAll(
        "[itemprop='recipeInstructions'] li, [itemprop='recipeInstructions'] p"
      )
      .forEach((el) => {
        const text = el.innerText || el.textContent || "";
        const cleaned = text.replace(/\s+/g, " ").trim();
        if (cleaned) steps.add(cleaned);
      });

    if (steps.size === 0) {
      // If container is just [itemprop='recipeInstructions'], split its content
      const container = document.querySelector("[itemprop='recipeInstructions']");
      if (container) {
        const text = container.innerText || container.textContent || "";
        text
          .split(/\r?\n+/)
          .map((t) => t.replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .forEach((line) => steps.add(line));
      }
    }

    if (steps.size === 0) {
      // Heading-based heuristic: multiple languages and labels
      const stepHeadingTerms = [
        "instructions",
        "directions",
        "method",
        "steps",
        "procedure",
        "preparo",
        "preparação",
        "modo de preparo",
        "modo de preparação",
        "como fazer",
        "instruções",
        "pasos",
        "preparación",
        "procedimiento",
        "como preparar",
        "preparation"
      ];
      let heading = null;
      for (const term of stepHeadingTerms) {
        heading = findHeadingLike(term);
        if (heading) break;
      }

      if (heading) {
        collectStepsFromHeading(heading, steps);
      }
    }

    // Fallback: look for common recipe-step containers by class/id
    if (steps.size === 0) {
      const stepSelectors = [
        "[class*='instruction'] ol li, [class*='instruction'] ul li",
        "[class*='instruction'] p",
        "[class*='step'] ol li, [class*='step'] ul li",
        "[class*='preparo'] ol li, [class*='preparo'] ul li, [class*='preparação'] ol li, [class*='preparação'] ul li",
        "[class*='directions'] ol li, [class*='directions'] ul li",
        "[class*='method'] ol li, [class*='method'] ul li",
        "[class*='pasos'] ol li, [class*='pasos'] ul li",
        ".recipe-steps li",
        ".recipe-instructions li",
        "[data-testid*='instruction'] li"
      ];
      for (const sel of stepSelectors) {
        try {
          document.querySelectorAll(sel).forEach((el) => {
            const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
            if (text && text.length > 15) steps.add(text);
          });
          if (steps.size > 0) break;
        } catch (_) {}
      }
    }

    // Fallback: numbered lines in a block (e.g. "1. Do this.\n2. Do that.")
    if (steps.size === 0) {
      const blocks = document.querySelectorAll("p, div[class*='content'], div[class*='recipe'], div[class*='step'], section, article");
      for (const block of blocks) {
        const text = (block.innerText || block.textContent || "").trim();
        if (!text || text.length < 80) continue;
        const parts = text.split(/\n\s*\d+[.)]\s+/).filter((p) => p.trim().length > 15);
        if (parts.length >= 2) {
          parts.forEach((p) => {
            const cleaned = p.replace(/\s+/g, " ").trim().replace(/^\d+[.)]\s*/, "");
            if (cleaned.length > 20) steps.add(cleaned);
          });
          if (steps.size >= 2) break;
        }
      }
    }

    // Last resort: longest ordered list on the page (steps are often in an ol)
    if (steps.size === 0) {
      const lists = document.querySelectorAll("ol");
      let best = [];
      for (const ol of lists) {
        const items = Array.from(ol.querySelectorAll(":scope > li"))
          .map((li) => (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim())
          .filter((t) => t.length > 20);
        if (items.length > best.length && items.length >= 2) best = items;
      }
      best.forEach((t) => steps.add(t));
    }

    return Array.from(steps);
  }

  function collectStepsFromHeading(heading, steps) {
    let cur = heading.nextElementSibling;
    const maxSiblings = 20;
    let seen = 0;

    while (cur && seen < maxSiblings) {
      if (cur.matches("ol, ul")) {
        cur.querySelectorAll("li").forEach((li) => {
          const text = (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim();
          if (text) steps.add(text);
        });
        if (steps.size > 0) return;
      }
      // Wrapper div/section: look for first ol/ul inside
      const list = cur.querySelector("ol, ul");
      if (list) {
        list.querySelectorAll("li").forEach((li) => {
          const text = (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim();
          if (text) steps.add(text);
        });
        if (steps.size > 0) return;
      }
      // Collect paragraphs if they look like steps
      if (cur.matches("p")) {
        const text = (cur.innerText || cur.textContent || "").replace(/\s+/g, " ").trim();
        if (text.length > 15) steps.add(text);
      }
      cur = cur.nextElementSibling;
      seen++;
    }

    // Same section: find any list after this heading (e.g. Panelinha structure)
    const container = heading.closest("section, article, div[class]");
    if (container && steps.size === 0) {
      const lists = container.querySelectorAll("ol, ul");
      let bestList = null;
      let bestCount = 0;
      const headingPos = heading.getBoundingClientRect().top;
      for (const list of lists) {
        if (list.contains(heading)) continue;
        const rect = list.getBoundingClientRect();
        if (rect.top < headingPos - 50) continue;
        const items = list.querySelectorAll(":scope > li");
        const valid = Array.from(items).filter((li) => {
          const t = (li.innerText || li.textContent || "").trim();
          return t.length > 15;
        });
        if (valid.length > bestCount && valid.length >= 2) {
          bestCount = valid.length;
          bestList = list;
        }
      }
      if (bestList) {
        bestList.querySelectorAll(":scope > li").forEach((li) => {
          const text = (li.innerText || li.textContent || "").replace(/\s+/g, " ").trim();
          if (text) steps.add(text);
        });
      }
    }
  }

  function findHeadingLike(term) {
    const lowerTerm = term.toLowerCase();
    const headings = Array.from(
      document.querySelectorAll("h1, h2, h3, h4, h5, h6, strong, .section-title, .heading, [class*='title'], [class*='heading']")
    );

    return (
      headings.find((h) => {
        const text = (h.innerText || h.textContent || "").toLowerCase().trim();
        return text === lowerTerm || text.includes(lowerTerm);
      }) || null
    );
  }

  function findMainImageFallback() {
    // Prefer explicitly marked recipe images
    const explicit = document.querySelector(
      "[itemprop='image'] img, [itemprop='image'], .recipe-image img, .recipe-hero img"
    );
    if (explicit && explicit instanceof HTMLImageElement && explicit.src) {
      return explicit.src;
    }
    if (explicit && !(explicit instanceof HTMLImageElement)) {
      const bg = getComputedStyle(explicit).backgroundImage;
      const match = bg && bg.match(/url\(["']?(.*?)["']?\)/);
      if (match && match[1]) return match[1];
    }

    // Heuristic: biggest image near top of page
    const images = Array.from(document.images || []);
    let best = null;
    let bestScore = 0;

    for (const img of images) {
      if (!img.src) continue;
      const rect = img.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area < 10_000) continue; // skip tiny images/icons

      const topWeight = Math.max(0, 1 - rect.top / window.innerHeight);
      const score = area * (0.5 + topWeight);
      if (score > bestScore) {
        bestScore = score;
        best = img;
      }
    }

    return best?.src || null;
  }

  function ensureFonts() {
    // @font-face is ignored inside shadow roots, so fonts load from the page head.
    if (document.getElementById(FONT_LINK_ID)) return;
    const link = document.createElement("link");
    link.id = FONT_LINK_ID;
    link.rel = "stylesheet";
    link.href = FONT_URL;
    (document.head || document.documentElement).appendChild(link);
  }

  function showOverlay(recipe) {
    removeOverlay();
    ensureFonts();

    const root = document.createElement("div");
    root.id = OVERLAY_ID;
    root.setAttribute("aria-label", "Chef's Mode");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");

    const shadow = root.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = CHEFS_MODE_STYLES;
    shadow.appendChild(style);

    const meta = recipe.meta || {};
    const metaItems = [
      ["Serves", meta.servings],
      ["Prep", meta.prepTime],
      ["Cook", meta.cookTime],
      ["Total", meta.totalTime]
    ].filter(([, v]) => v);

    const ingredients = recipe.ingredients || [];
    const steps = recipe.steps || [];

    const checkSvg = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5"/></svg>`;

    const innerHTML = `
      <div class="cm-app">
        <div class="cm-page">
          <div class="cm-topbar">
            <p class="cm-brand">Chef's Mode</p>
            <button type="button" class="cm-close" aria-label="Close Chef's Mode">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l12 12M16 4L4 16"/></svg>
            </button>
          </div>

          ${
            recipe.image
              ? `<figure class="cm-image"><img src="${encodeURI(recipe.image)}" alt="" /></figure>`
              : ""
          }

          <header class="cm-header">
            <h1 class="cm-title">${safeText(recipe.title || "Recipe")}</h1>
            ${
              metaItems.length
                ? `<ul class="cm-meta">${metaItems
                    .map(
                      ([label, value]) =>
                        `<li><span class="cm-label">${label}</span><span class="cm-meta-value">${safeText(value)}</span></li>`
                    )
                    .join("")}</ul>`
                : ""
            }
          </header>


          <main class="cm-main">
            <section class="cm-ingredients" aria-labelledby="cm-ing-h">
              <div class="cm-section-head">
                <h2 id="cm-ing-h" class="cm-label">Ingredients</h2>
                ${ingredients.length ? `<span class="cm-label cm-count">0/${ingredients.length}</span>` : ""}
              </div>
              ${
                ingredients.length
                  ? `<ul>${ingredients
                      .map(
                        (i) =>
                          `<li><label class="cm-ingredient"><input type="checkbox" /><span class="cm-check" aria-hidden="true">${checkSvg}</span><span class="cm-ingredient-text">${safeText(i)}</span></label></li>`
                      )
                      .join("")}</ul>`
                  : `<p class="cm-empty">No ingredients detected.</p>`
              }
            </section>
            <section class="cm-steps" aria-labelledby="cm-steps-h">
              <div class="cm-section-head">
                <h2 id="cm-steps-h" class="cm-label">Method</h2>
                ${steps.length ? `<span class="cm-label cm-count">${steps.length} steps</span>` : ""}
              </div>
              ${
                steps.length
                  ? `<ol>${steps
                      .map(
                        (s, idx) =>
                          `<li class="cm-step" tabindex="0"><span class="cm-step-num">${idx + 1}.</span><p>${safeText(s)}</p></li>`
                      )
                      .join("")}</ol>`
                  : `<p class="cm-empty">No steps detected.</p>`
              }
            </section>
          </main>

        </div>
      </div>
    `;

    const temp = document.createElement("div");
    temp.innerHTML = innerHTML;
    while (temp.firstChild) {
      shadow.appendChild(temp.firstChild);
    }

    // Lock background scroll
    previousHtmlOverflow = document.documentElement.style.overflow;
    previousBodyOverflow = document.body ? document.body.style.overflow : "";
    document.documentElement.style.overflow = "hidden";
    if (document.body) {
      document.body.style.overflow = "hidden";
    }

    document.documentElement.appendChild(root);

    const close = () => {
      removeOverlay();
      chefsModeActive = false;
      document.removeEventListener("keydown", onKey, true);
    };

    shadow.querySelector(".cm-close")?.addEventListener("click", close);

    const count = shadow.querySelector(".cm-ingredients .cm-count");
    const checkboxes = shadow.querySelectorAll(".cm-ingredient input");
    checkboxes.forEach((cb) =>
      cb.addEventListener("change", () => {
        if (count) {
          const done = Array.from(checkboxes).filter((c) => c.checked).length;
          count.textContent = `${done}/${checkboxes.length}`;
        }
      })
    );

    shadow.querySelectorAll(".cm-step").forEach((step) => {
      const toggle = () => step.classList.toggle("is-done");
      step.addEventListener("click", toggle);
      step.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle();
        }
      });
    });

    function onKey(event) {
      if (!document.getElementById(OVERLAY_ID)) {
        document.removeEventListener("keydown", onKey, true);
        return;
      }
      if (event.key === "Escape") {
        close();
      }
    }
    document.addEventListener("keydown", onKey, true);
  }

  function removeOverlay() {
    const root = document.getElementById(OVERLAY_ID);
    if (root && root.parentElement) {
      root.parentElement.removeChild(root);
    }

    // Restore background scroll
    document.documentElement.style.overflow = previousHtmlOverflow;
    if (document.body) {
      document.body.style.overflow = previousBodyOverflow;
    }
  }

  function toTitleCase(str) {
    if (!str) return "";
    return str
      .toLowerCase()
      .split(/\s+/)
      .map((word) => {
        if (!word) return "";
        return word.charAt(0).toUpperCase() + word.slice(1);
      })
      .join(" ");
  }

  function extractMetaFromSchema(node) {
    const meta = {};

    if (node.recipeYield) {
      if (Array.isArray(node.recipeYield)) {
        meta.servings = String(node.recipeYield[0]);
      } else {
        meta.servings = String(node.recipeYield);
      }
    }

    if (node.prepTime) {
      meta.prepTime = formatDuration(node.prepTime);
    }
    if (node.cookTime) {
      meta.cookTime = formatDuration(node.cookTime);
    }
    if (node.totalTime) {
      meta.totalTime = formatDuration(node.totalTime);
    }

    return meta;
  }

  function extractMetaFallback() {
    const meta = {};

    const servingsEl =
      document.querySelector("[itemprop='recipeYield']") ||
      document.querySelector("[itemprop='yield']");
    if (servingsEl) {
      const text = servingsEl.innerText || servingsEl.textContent || "";
      if (text.trim()) meta.servings = text.trim();
    }

    const prepEl = document.querySelector("[itemprop='prepTime']");
    if (prepEl && prepEl.getAttribute("content")) {
      meta.prepTime = formatDuration(prepEl.getAttribute("content"));
    }

    const cookEl = document.querySelector("[itemprop='cookTime']");
    if (cookEl && cookEl.getAttribute("content")) {
      meta.cookTime = formatDuration(cookEl.getAttribute("content"));
    }

    const totalEl = document.querySelector("[itemprop='totalTime']");
    if (totalEl && totalEl.getAttribute("content")) {
      meta.totalTime = formatDuration(totalEl.getAttribute("content"));
    }

    return meta;
  }

  function formatDuration(value) {
    if (!value) return "";
    // Handle ISO8601 duration like PT1H30M
    const isoMatch = String(value).match(/^P(T.*)$/i) || String(value).match(/^PT/i);
    if (isoMatch) {
      const hoursMatch = String(value).match(/(\d+)\s*H/i);
      const minsMatch = String(value).match(/(\d+)\s*M/i);
      const hours = hoursMatch ? parseInt(hoursMatch[1], 10) : 0;
      const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
      const parts = [];
      if (hours) parts.push(`${hours} hr${hours > 1 ? "s" : ""}`);
      if (mins) parts.push(`${mins} min`);
      if (parts.length) return parts.join(" ");
    }
    return String(value);
  }
  function decodeHtmlEntities(str) {
    if (!str || typeof str !== "string") return str;
    const div = document.createElement("div");
    let decoded = str;
    let prev;
    let iterations = 0;
    const maxIterations = 5;
    do {
      prev = decoded;
      div.innerHTML = decoded
        .replace(/</g, "\uFFFC")
        .replace(/>/g, "\uFFFD");
      decoded = (div.textContent || div.innerText || "")
        .replace(/\uFFFC/g, "<")
        .replace(/\uFFFD/g, ">");
      iterations++;
    } while (decoded !== prev && iterations < maxIterations);
    return decoded;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function safeText(str) {
    return escapeHtml(decodeHtmlEntities(str));
  }
})();

