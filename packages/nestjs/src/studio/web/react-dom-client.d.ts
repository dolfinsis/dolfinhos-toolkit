// Só o que a página usa do react-dom (evita uma dependência de tipos para uma função).
declare module 'react-dom/client' {
  export function createRoot(container: Element): { render(children: import('react').ReactNode): void; unmount(): void };
}
