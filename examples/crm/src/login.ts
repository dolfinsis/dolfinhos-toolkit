import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  Body,
  type CanActivate,
  Controller,
  createParamDecorator,
  type ExecutionContext,
  Get,
  Header,
  Injectable,
  Post,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { z } from 'zod';

export interface Usuario {
  id: string;
  nome: string;
  empresa: string;
  papel: 'ADMIN' | 'VENDEDOR';
}

const PUBLICA = 'isPublic';
/** Rota sem login. O Dolfinhos reconhece esta marca e não mostra a rota para a IA. */
export const Publica = () => SetMetadata(PUBLICA, true);
export const Logado = createParamDecorator((_: unknown, context: ExecutionContext): Usuario => context.switchToHttp().getRequest().usuario);

const sal = randomBytes(16);
const resumo = (senha: string) => scryptSync(senha, sal, 32);
// Pessoas fictícias, todas com a mesma senha de demonstração.
const senhaDemo = resumo('demo1234');
const usuarios: Record<string, Usuario> = {
  'ana@acme.test': { id: 'ana', nome: 'Ana', empresa: 'acme', papel: 'ADMIN' },
  'bia@acme.test': { id: 'bia', nome: 'Bia', empresa: 'acme', papel: 'VENDEDOR' },
  'caio@beta.test': { id: 'caio', nome: 'Caio', empresa: 'beta', papel: 'ADMIN' },
};
// shortcut: sessões em memória e sem limite de tentativas, só para o exemplo; na sua aplicação, use o login que ela já tem.
const sessoes = new Map<string, { usuario: Usuario; ate: number }>();

/** O guard de sempre: põe em `req.usuario` quem está logado. */
@Injectable()
export class LoginGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext) {
    if (this.reflector.getAllAndOverride<boolean>(PUBLICA, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest();
    const sessao = sessoes.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (!sessao || sessao.ate < Date.now()) throw new UnauthorizedException('Entre para continuar.');
    req.usuario = sessao.usuario;
    return true;
  }
}

const Credenciais = z.object({ email: z.string().max(200), senha: z.string().max(200) });

@Controller()
@Publica()
export class LoginController {
  @Post('login')
  entrar(@Body({ schema: Credenciais }) { email, senha }: z.infer<typeof Credenciais>) {
    const usuario = Object.hasOwn(usuarios, email) ? usuarios[email] : undefined;
    if (!timingSafeEqual(resumo(senha), senhaDemo) || !usuario) throw new UnauthorizedException('E-mail ou senha incorretos.');
    const token = randomBytes(32).toString('base64url');
    sessoes.set(token, { usuario, ate: Date.now() + 8 * 60 * 60 * 1000 });
    return { token, usuario };
  }

  @Get()
  @Header('content-type', 'text/html; charset=utf-8')
  pagina() {
    return PAGINA;
  }
}

const PAGINA = `<!doctype html>
<html lang="pt-BR">
<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Entrar no CRM</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 22rem; margin: 15vh auto; padding: 0 1rem; color: #1c2430 }
  form { display: grid; gap: 1rem } label { display: grid; gap: .25rem }
  input, select, button { font: inherit; padding: .6rem; border: 1px solid #7a8699; border-radius: 6px; background: #fff; color: inherit }
  button { background: #14506e; border-color: #14506e; color: #fff; cursor: pointer } [role=alert] { color: #a3211b; margin: 0 }
</style>
<h1>CRM de exemplo</h1>
<form>
  <label>Pessoa <select name="email">
    ${Object.entries(usuarios)
      .map(([email, u]) => `<option value="${email}">${u.nome}, ${u.papel === 'ADMIN' ? 'administra' : 'vende'} na ${u.empresa}</option>`)
      .join('')}
  </select></label>
  <label>Senha <input name="senha" type="password" value="demo1234" autocomplete="off"></label>
  <button>Entrar</button>
  <p role="alert"></p>
</form>
<script>
  document.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await fetch('/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
    const data = await res.json();
    if (!res.ok) return void (document.querySelector('[role=alert]').textContent = data.message);
    location.href = '/dolfinhos/studio#token=' + encodeURIComponent(data.token);
  });
</script>
</html>`;
