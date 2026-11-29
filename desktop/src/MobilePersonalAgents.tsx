import { useEffect, useState, type ComponentProps } from "react";
import CloudAgents from "./CloudAgents";

export default function MobilePersonalAgents(props: ComponentProps<typeof CloudAgents>) {
  const [legacy, setLegacy] = useState(() => Boolean(window.history.state?.hubLegacyGateway));
  useEffect(() => {
    const restore = () => setLegacy(Boolean(window.history.state?.hubLegacyGateway));
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const [revision, setRevision] = useState(0);
  function reset(mode: boolean) {
    // A gateway history entry must never select an unrelated local session.
    const current = { ...window.history.state };
    for (const key of Object.keys(current)) if (key.startsWith("hubCloud")) delete current[key];
    if (mode) {
      window.history.pushState({ ...current, hubLegacyGateway: true }, "");
    } else if (legacy && current.hubLegacyGateway) {
      window.history.go(-1 - Number(Boolean(window.history.state?.hubCloudAgentChat)) - Number(Boolean(window.history.state?.hubCloudAgentPane)));
      return;
    } else {
      window.history.replaceState(current, "");
    }
    setLegacy(mode);
    setRevision(n => n + 1);
  }
  return <CloudAgents {...props} key={`${revision}-${legacy}`} openRecentOnEntry={!legacy && props.openRecentOnEntry} personal={!legacy} legacyReader={legacy}
    onSwitchHistory={() => reset(!legacy)} onPersonalSaved={() => reset(false)} />;
}
