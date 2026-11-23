import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { firebaseConfigured, signIn } from './firebase.ts';
import { CommandNode } from './state/commandNode.ts';
import './styles.css';

const node = new CommandNode();
if (firebaseConfigured) signIn((u) => console.info('[BeaconGrid] signed in:', u ? 'anonymous' : 'none'));
void node.start();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App node={node} />
  </StrictMode>,
);
