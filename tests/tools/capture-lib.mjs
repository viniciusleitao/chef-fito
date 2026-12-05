// Pure helpers for capture.mjs, importable by tests.

export function draftExpectation(overlay, schema) {
  const broken = !overlay || overlay.nothingFound || overlay.ingredients.length < 2 || overlay.steps.length < 1;
  if (broken) {
    return {
      knownIssue: "Chef's Mode found no usable recipe when this page was saved",
      expect: { title: overlay?.title || "", minIngredients: 2, minSteps: 1 }
    };
  }
  const expect = {
    title: overlay.title,
    ingredients: overlay.ingredients.length,
    steps: overlay.steps.length,
    firstIngredient: overlay.ingredients[0],
    lastStep: overlay.steps[overlay.steps.length - 1],
    hasImage: overlay.hasImage
  };
  if (overlay.meta.Serves) expect.servings = overlay.meta.Serves;
  if (overlay.subRecipes.length) expect.subRecipes = overlay.subRecipes;
  const notes = [];
  if (schema && schema.ingredients && schema.ingredients !== expect.ingredients) {
    notes.push(`Page's Recipe data lists ${schema.ingredients} ingredients; Chef's Mode shows ${expect.ingredients}.`);
  }
  if (schema && schema.steps && schema.steps !== expect.steps) {
    notes.push(`Page's Recipe data has ${schema.steps} steps; Chef's Mode shows ${expect.steps}.`);
  }
  return { knownIssue: null, expect, notes };
}
