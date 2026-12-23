import { DolfinhosAssistant, DolfinhosProvider, expressionFor, OperatorHead, useDolfinhos } from 'dolfinhos/react';
import { DolfinhosStudio, StudioProvider } from 'dolfinhos/studio';
import 'dolfinhos/react/styles.css';
import 'dolfinhos/studio/styles.css';
import { createRoot } from 'react-dom/client';

function Painel() {
  const { sendMessage } = useDolfinhos();
  return <button onClick={() => void sendMessage('oi')}>{expressionFor('run.started')}</button>;
}

createRoot(document.getElementById('raiz')!).render(
  <DolfinhosProvider endpoint="/dolfinhos">
    <Painel />
    <DolfinhosAssistant placement="bottom" suggestions={['oi']} onDataChange={async () => {}} />
    <OperatorHead avatar={{ shape: 'egg', color: '#2563eb', eyes: 1 } as never} />
    <StudioProvider endpoint="/dolfinhos">
      <DolfinhosStudio />
    </StudioProvider>
  </DolfinhosProvider>,
);
