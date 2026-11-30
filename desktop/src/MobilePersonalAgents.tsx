import { useState, type ComponentProps } from "react";
import CloudAgents from "./CloudAgents";

export default function MobilePersonalAgents(props: ComponentProps<typeof CloudAgents>) {
  const [revision, setRevision] = useState(0);
  return <CloudAgents {...props} key={revision} onPersonalSaved={() => setRevision(value => value + 1)} />;
}
