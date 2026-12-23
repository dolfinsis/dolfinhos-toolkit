import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

export const FASES = ['novo', 'proposta', 'ganho', 'perdido'] as const;
export type Fase = (typeof FASES)[number];

export interface Cliente {
  id: number;
  empresa: string;
  nome: string;
  telefone: string;
}
export interface Negocio {
  id: number;
  empresa: string;
  clienteId: number;
  titulo: string;
  /** Em reais. */
  valor: number;
  fase: Fase;
}

/** O CRM, sem nada de IA. Todo acesso exige a empresa: é aqui que uma não enxerga a outra. */
@Injectable()
export class Crm {
  private readonly clientes: Cliente[] = [
    { id: 1, empresa: 'acme', nome: 'Padaria Sol', telefone: '11 90000-0001' },
    { id: 2, empresa: 'acme', nome: 'Oficina Lua', telefone: '11 90000-0002' },
    { id: 3, empresa: 'beta', nome: 'Hotel Mar', telefone: '21 90000-0003' },
  ];
  private readonly negocios: Negocio[] = [
    { id: 1, empresa: 'acme', clienteId: 1, titulo: 'Forno novo', valor: 8_000, fase: 'proposta' },
    { id: 2, empresa: 'acme', clienteId: 2, titulo: 'Elevador automotivo', valor: 32_000, fase: 'novo' },
    { id: 3, empresa: 'acme', clienteId: 1, titulo: 'Vitrine', valor: 3_500, fase: 'ganho' },
    { id: 4, empresa: 'beta', clienteId: 3, titulo: 'Reforma da recepção', valor: 90_000, fase: 'novo' },
  ];
  private proximoId = 5;
  /** Mensagens que teriam saído pelo WhatsApp da empresa. */
  readonly enviadas: Array<{ clienteId: number; texto: string }> = [];

  listarClientes(empresa: string, busca = '') {
    return this.clientes.filter((c) => c.empresa === empresa && c.nome.toLowerCase().includes(busca.toLowerCase()));
  }

  cliente(empresa: string, id: number) {
    return achar(this.clientes, empresa, id, 'Cliente');
  }

  alterarCliente(empresa: string, id: number, dados: { telefone: string }) {
    return Object.assign(this.cliente(empresa, id), dados);
  }

  enviarMensagem(empresa: string, id: number, texto: string) {
    const { telefone } = this.cliente(empresa, id);
    this.enviadas.push({ clienteId: id, texto });
    return { enviada: true, telefone };
  }

  listarNegocios(empresa: string, fase?: Fase) {
    return this.negocios.filter((n) => n.empresa === empresa && (!fase || n.fase === fase));
  }

  negocio(empresa: string, id: number) {
    return achar(this.negocios, empresa, id, 'Negócio');
  }

  criarNegocio(empresa: string, dados: Pick<Negocio, 'clienteId' | 'titulo' | 'valor'>) {
    this.cliente(empresa, dados.clienteId);
    const negocio: Negocio = { ...dados, id: this.proximoId++, empresa, fase: 'novo' };
    this.negocios.push(negocio);
    return negocio;
  }

  moverNegocio(empresa: string, id: number, fase: Fase) {
    const negocio = this.negocio(empresa, id);
    if (negocio.fase === 'ganho' || negocio.fase === 'perdido') throw new ConflictException(`O negócio "${negocio.titulo}" já foi encerrado como ${negocio.fase}.`);
    negocio.fase = fase;
    return negocio;
  }

  excluirNegocio(empresa: string, id: number) {
    this.negocios.splice(this.negocios.indexOf(this.negocio(empresa, id)), 1);
    return { excluido: true };
  }
}

function achar<T extends { id: number; empresa: string }>(lista: T[], empresa: string, id: number, tipo: string): T {
  const item = lista.find((i) => i.id === id && i.empresa === empresa);
  if (!item) throw new NotFoundException(`${tipo} ${id} não existe.`);
  return item;
}
