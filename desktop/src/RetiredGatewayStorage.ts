export function clearRetiredGatewayStorage() {
  for (const key of Object.keys(localStorage)) {
    if (/^hub-cloud-last:[a-f0-9]{64}$/.test(key) || key.startsWith("hub-handoff-selection:")) {
      localStorage.removeItem(key);
    }
  }
}
