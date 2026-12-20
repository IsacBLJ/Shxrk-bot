// Add visual dividers between settings without changing any controls or their order.
const json = value => value?.toJSON ? value.toJSON() : value;
function countComponents(component) {
  const c = json(component);
  return 1 + (c.components ?? []).reduce((n, child) => n + countComponents(child), 0) +
    (c.accessory ? countComponents(c.accessory) : 0);
}
export function formatConfigPayload(payload) {
  if (!payload?.components || payload.components.length !== 1) return payload;
  const container = json(payload.components[0]);
  if (container?.type !== 17 || !container.components?.length) return payload;
  const original = container.components;
  let count = countComponents(container), changed = false;
  const components = [];
  let previousControl = false;
  for (const component of original) {
    const c = json(component);
    if (previousControl && [9, 10].includes(c.type) && count < 40) {
      components.push({ type: 14, divider: true, spacing: 1 });
      count++;
      changed = true;
    }
    components.push(component);
    previousControl = c.type === 1 || c.type === 9;
  }
  return changed ? { ...payload, components: [{ ...container, components }] } : payload;
}

export function formatConfigurationResponses(interaction) {
  for (const method of ['reply', 'update', 'editReply']) {
    if (typeof interaction[method] !== 'function') continue;
    const original = interaction[method].bind(interaction);
    interaction[method] = (payload, ...args) => original(formatConfigPayload(payload), ...args);
  }
}
