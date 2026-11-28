"use strict";

function validateIngredients(body) {
  const ingredients = body && body.ingredients;
  if (!ingredients || !Array.isArray(ingredients.softs) || !Array.isArray(ingredients.messages)) {
    return { ok: false, error: "需要 {ingredients:{core,softs,messages}}" };
  }
  return { ok: true, ingredients };
}

function toUpstreamBody(body, assemble) {
  const checked = validateIngredients(body);
  if (!checked.ok) return checked;
  const assembled = assemble(checked.ingredients.core, checked.ingredients.softs, body.sysBudget);
  const upstream = Object.assign({}, body, {
    messages: [{ role: "system", content: assembled.sys }].concat(checked.ingredients.messages)
  });
  delete upstream.ingredients;
  delete upstream.sysBudget;
  return { ok: true, body: upstream, dropped: assembled.dropped };
}

module.exports = { validateIngredients, toUpstreamBody };
