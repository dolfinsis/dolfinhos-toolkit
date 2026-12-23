import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { from, lastValueFrom, type Observable } from 'rxjs';

/**
 * Respeita o `Idempotency-Key` que o Dolfinhos manda em toda alteração: a
 * mesma chave devolve a resposta da primeira vez, sem repetir o efeito.
 */
@Injectable()
export class Idempotencia implements NestInterceptor {
  // shortcut: em memória e sem expirar; em produção, uma tabela com chave única e prazo, gravada na mesma transação.
  private readonly respostas = new Map<string, Promise<unknown>>();

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const chave = req.headers['idempotency-key'];
    if (!chave || !req.usuario) return next.handle();
    const id = JSON.stringify([req.usuario.id, req.method, req.originalUrl, chave]);
    let resposta = this.respostas.get(id);
    if (!resposta) {
      resposta = lastValueFrom(next.handle());
      this.respostas.set(id, resposta);
      // Deu erro: nada mudou, então a próxima tentativa roda de verdade.
      resposta.catch(() => this.respostas.delete(id));
    }
    return from(resposta);
  }
}
