import { AiCapability } from 'dolfinhos/nestjs';
import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Crm, FASES } from './crm.js';
import { Logado, type Usuario } from './login.js';

const Id = z.coerce.number().int().positive();
const Busca = z.object({ busca: z.string().max(100).optional() });
const Filtro = z.object({ fase: z.enum(FASES).optional() });
const Telefone = z.object({ telefone: z.string().min(8).max(20) });
const Mensagem = z.object({ texto: z.string().min(1).max(1000) });
const NovoNegocio = z.object({ clienteId: z.number().int().positive(), titulo: z.string().min(2).max(120), valor: z.number().positive().describe('Em reais') });
const Movimento = z.object({ fase: z.enum(FASES) });

/** Controllers comuns. O `@AiCapability` só acrescenta o que a rota não conta sozinha. */
@Controller('clientes')
export class ClientesController {
  constructor(private readonly crm: Crm) {}

  @AiCapability({ title: 'Listar clientes' })
  @Get()
  listar(@Logado() u: Usuario, @Query({ schema: Busca }) { busca }: z.infer<typeof Busca>) {
    return this.crm.listarClientes(u.empresa, busca);
  }

  @AiCapability({ title: 'Ver cliente' })
  @Get(':id')
  ver(@Logado() u: Usuario, @Param('id', { schema: Id }) id: number) {
    return this.crm.cliente(u.empresa, id);
  }

  @AiCapability({ title: 'Alterar telefone do cliente' })
  @Patch(':id')
  alterar(@Logado() u: Usuario, @Param('id', { schema: Id }) id: number, @Body({ schema: Telefone }) dados: z.infer<typeof Telefone>) {
    return this.crm.alterarCliente(u.empresa, id, dados);
  }

  // `send`: fala com alguém de fora, então sempre pergunta antes.
  @AiCapability({ title: 'Mandar mensagem ao cliente', kind: 'send', effects: ['O cliente recebe a mensagem no WhatsApp.'] })
  @Post(':id/mensagens')
  mensagem(@Logado() u: Usuario, @Param('id', { schema: Id }) id: number, @Body({ schema: Mensagem }) { texto }: z.infer<typeof Mensagem>) {
    return this.crm.enviarMensagem(u.empresa, id, texto);
  }
}

@Controller('negocios')
export class NegociosController {
  constructor(private readonly crm: Crm) {}

  @AiCapability({ title: 'Listar negócios', description: 'Negócios da empresa, com valor em reais e fase.' })
  @Get()
  listar(@Logado() u: Usuario, @Query({ schema: Filtro }) { fase }: z.infer<typeof Filtro>) {
    return this.crm.listarNegocios(u.empresa, fase);
  }

  @AiCapability({ title: 'Ver negócio' })
  @Get(':id')
  ver(@Logado() u: Usuario, @Param('id', { schema: Id }) id: number) {
    return this.crm.negocio(u.empresa, id);
  }

  @AiCapability({ title: 'Criar negócio', effects: ['O negócio entra na fase "novo".'] })
  @Post()
  criar(@Logado() u: Usuario, @Body({ schema: NovoNegocio }) dados: z.infer<typeof NovoNegocio>) {
    return this.crm.criarNegocio(u.empresa, dados);
  }

  // A regra vale porque o serviço a confere; escrita aqui, a IA nem tenta e sabe explicar.
  @AiCapability({ title: 'Mover negócio de fase', rules: ['Negócio ganho ou perdido está encerrado e não muda mais de fase.'], examples: ['passa o forno da padaria para ganho'] })
  @Post(':id/mover')
  mover(@Logado() u: Usuario, @Param('id', { schema: Id }) id: number, @Body({ schema: Movimento }) { fase }: z.infer<typeof Movimento>) {
    return this.crm.moverNegocio(u.empresa, id, fase);
  }

  @AiCapability({ title: 'Excluir negócio' })
  @Delete(':id')
  excluir(@Logado() u: Usuario, @Param('id', { schema: Id }) id: number) {
    if (u.papel !== 'ADMIN') throw new ForbiddenException('Só quem administra exclui negócios.');
    return this.crm.excluirNegocio(u.empresa, id);
  }
}
