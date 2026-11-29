import { useState, type ComponentProps } from "react";
import CloudAgents from "./CloudAgents";

export default function MobilePersonalAgents(props: ComponentProps<typeof CloudAgents>) {
  const [legacy, setLegacy] = useState(false);
  const [revision, setRevision] = useState(0);
  function reset(mode: boolean) {
    // A gateway history entry must never select an unrelated local session.
    const current = { ...window.history.state };
    for (const key of Object.keys(current)) if (key.startsWith("hubCloud")) delete current[key];
    window.history.replaceState(current, "");
    setLegacy(mode);
    setRevision(n => n + 1);
  }
  return <CloudAgents {...props} key={revision} personal={!legacy} legacyReader={legacy}
    onSwitchHistory={() => reset(!legacy)} onPersonalSaved={() => reset(false)} />;
}
