import { useState, type ComponentProps } from "react";
import CloudAgents from "./CloudAgents";

export default function MobilePersonalAgents(props: ComponentProps<typeof CloudAgents>) {
  const [saved, setSaved] = useState({ revision: 0, incomingDraft: "" });
  return <CloudAgents {...props} key={saved.revision} incomingDraft={saved.incomingDraft} onPersonalSaved={incomingDraft => setSaved(value => ({ revision: value.revision + 1, incomingDraft: incomingDraft ?? "" }))} />;
}
