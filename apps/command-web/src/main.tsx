import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { firebaseConfigured, signIn } from "./firebase.ts";
import { CommandNode } from "./state/commandNode.ts";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./styles.css";
import { applyTheme } from "./ui/theme.ts";

applyTheme();

const node = new CommandNode();
if (firebaseConfigured)
  signIn((u) =>
    console.info("[BeaconGrid] signed in:", u ? "anonymous" : "none"),
  );
void node.start();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App node={node} />
  </StrictMode>,
);
