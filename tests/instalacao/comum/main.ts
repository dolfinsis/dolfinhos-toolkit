import { rodar } from './fluxo.js';

rodar().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
