import { DolfinhosAssistant, DolfinhosProvider } from 'dolfinhos/react';
import 'dolfinhos/react/styles.css';

export default function Pagina() {
  return (
    <DolfinhosProvider endpoint="/api/dolfinhos">
      <p data-dolfinhos="clientes:1">oi</p>
      <DolfinhosAssistant />
    </DolfinhosProvider>
  );
}
