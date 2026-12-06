// Small hand-written pages, one per markup pattern Chef's Mode has to handle.
// They are not copies of real sites (those live in fixtures/sites); they pin
// down each extraction path so a change to one can't quietly break another.
//
// The heuristic pages all carry a "related articles" list and a "newsletter"
// list that are longer than the recipe's own lists, so the last-resort
// "longest list on the page" fallback can't pass a test by luck.
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROOT, installChromeStub, extractOffline } from "./helpers.mjs";

// knownIssue: the page is extracted wrongly today. The test is expected to
// fail, and starts failing the run as soon as it passes, so the marker gets
// removed together with the fix.
const CASES = {
  "jsonld-graph": {
    title: "Lemon Drizzle Cake & Icing",
    meta: { Serves: "8 slices", Prep: "15 min", Cook: "45 min", Total: "1 hr" },
    // The page lists the lemon twice (cake and icing): both are kept.
    ingredients: ["225g butter", "225g caster sugar", "4 eggs", "225g self-raising flour", "1 lemon, zested", "1 lemon, zested"],
    steps: ["Heat the oven to 180C.", "Beat the butter and sugar until pale.", "Fold in the eggs, flour and zest, then bake for 45 minutes."],
    hasImage: true
  },
  "jsonld-sections": {
    title: "Burger and fries",
    // The page prints its whole ingredient list twice: shown once.
    ingredients: ["500g beef mince", "4 buns", "4 potatoes", "Oil for frying"],
    steps: ["Shape the mince into four patties.", "Grill for four minutes a side.", "Cut the potatoes into batons.", "Fry twice until crisp."],
    stepGroups: ["Burgers", "Fries"]
  },
  "jsonld-nested-directions": {
    title: "Panqueca",
    ingredients: ["1 xícara de leite", "1 xícara de farinha", "2 ovos"],
    steps: ["Bata o leite, os ovos e a farinha.", "Unte a frigideira.", "Recheie e enrole."],
    stepGroups: ["Para a massa", "Para servir"]
  },
  "jsonld-html-strings": {
    title: "Brigadeiro",
    meta: { Serves: "30 unidades" },
    ingredients: ["1 lata de leite condensado"],
    steps: [
      "Em uma panela, misture o leite condensado, o chocolate e a manteiga.",
      "Cozinhe em fogo baixo, mexendo sempre, até desgrudar do fundo.",
      "Enrole e passe no granulado."
    ],
    hasImage: true
  },
  "jsonld-empty-then-microdata": {
    title: "Pesto alla genovese",
    meta: { Serves: "4 persone", Prep: "15 min" },
    ingredients: ["50 g di basilico", "30 g di pinoli", "70 g di parmigiano"],
    steps: ["Pestate l'aglio e i pinoli nel mortaio.", "Aggiungete il basilico e i formaggi, poi l'olio a filo."],
    hasImage: true
  },
  "microdata-subrecipes": {
    title: "Bolo de cenoura com cobertura",
    meta: { Serves: "12 porções" },
    subRecipes: ["Massa", "Cobertura"],
    ingredients: ["3 cenouras", "4 ovos", "2 xícaras de açúcar", "1 xícara de chocolate em pó", "1 colher de manteiga", "2 xícaras de açúcar"],
    steps: ["Bata as cenouras com os ovos e o óleo.", "Misture o açúcar e a farinha e asse por 40 minutos.", "Leve tudo ao fogo até engrossar e cubra o bolo."]
  },
  "heuristic-en": {
    title: "Tomato Soup",
    ingredients: ["1 kg tomatoes", "1 onion, chopped", "500 ml vegetable stock"],
    steps: ["Soften the onion in a little oil for five minutes.", "Add the tomatoes and stock, simmer, then blend smooth."]
  },
  "heuristic-pt": {
    title: "Bolo de Cenoura",
    ingredients: ["3 cenouras médias", "4 ovos", "2 xícaras de farinha de trigo"],
    steps: ["Bata no liquidificador as cenouras, os ovos e o óleo.", "Misture com a farinha e asse em forno médio por 40 minutos."]
  },
  "heuristic-es": {
    title: "Tortilla de patatas",
    ingredients: ["5 patatas medianas", "6 huevos", "1 cebolla"],
    steps: ["Pela y corta las patatas en láminas finas y fríelas despacio.", "Bate los huevos, mezcla con las patatas y cuaja por ambos lados."]
  },
  "heuristic-fr": {
    title: "Quiche lorraine",
    ingredients: ["1 pâte brisée", "200 g de lardons", "3 œufs"],
    steps: ["Étalez la pâte dans le moule et piquez le fond avec une fourchette.", "Mélangez les œufs et la crème, ajoutez les lardons et enfournez 30 minutes."]
  },
  "heuristic-it": {
    title: "Pasta alla carbonara",
    ingredients: ["320 g di spaghetti", "150 g di guanciale", "4 tuorli"],
    steps: ["Tagliate il guanciale a listarelle e rosolatelo in padella senza olio.", "Scolate la pasta al dente e mantecatela fuori dal fuoco con i tuorli."]
  },
  "heuristic-de": {
    title: "Apfelkuchen",
    ingredients: ["250 g Mehl", "3 Äpfel", "125 g Butter"],
    steps: ["Butter, Zucker und Eier schaumig rühren, dann das Mehl unterheben.", "Äpfel in Spalten auf den Teig legen und 45 Minuten bei 175 Grad backen."]
  },
  "heuristic-ja": {
    title: "肉じゃが",
    ingredients: ["じゃがいも 3個", "牛肉 200g", "玉ねぎ 1個"],
    steps: ["じゃがいもは皮をむいて一口大に切り、水にさらしておきます。", "鍋に油を熱して牛肉と野菜を炒め、だしと調味料を加えて煮込みます。"]
  }
};

test.beforeEach(async ({ context }) => {
  await installChromeStub(context);
});

for (const [name, { knownIssue, ...expected }] of Object.entries(CASES)) {
  test(name, async ({ page }) => {
    test.fail(!!knownIssue, knownIssue);
    const html = readFileSync(path.join(ROOT, "tests/fixtures/patterns", `${name}.html`), "utf8");
    const overlay = await extractOffline(page, `https://recipes.example/${name}`, html);
    expect(overlay.nothingFound).toBe(false);
    expect(overlay).toMatchObject({ meta: {}, stepGroups: [], subRecipes: [], hasImage: false, ...expected });
  });
}
