import { Component, OnDestroy, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { Subscription, debounceTime, forkJoin, merge } from 'rxjs';

import { PedidoService } from '../../core/services/pedido.service';
import { AvisoService } from '../../core/services/aviso.service';
import { NotificacaoSignalrService } from '../../core/services/notificacao-signalr.service';
import { DinheiroPipe } from '../../shared/pipes/dinheiro.pipe';
import { WhatsappService } from '../../core/services/whatsapp.service';
import { MOTIVOS_CANCELAMENTO } from '../../core/utils/cancelamento.utils';
import { ConfiguracaoLojaService } from '../../core/services/configuracao-loja.service';

// Status do backend (StatusPedido)
const STATUS_EM_PREPARO = 1;
const STATUS_SAIU_PARA_ENTREGA = 2;
const STATUS_ENTREGUE = 3;
const STATUS_AGUARDANDO_ENTREGADOR = 7;

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    DinheiroPipe
  ],
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.css']
})
export class Dashboard implements OnInit, OnDestroy {

  // Popup padrão de avisos (substitui alert/confirm)
  private aviso = inject(AvisoService);

  private signalR = inject(NotificacaoSignalrService);

  // Mensagens de WhatsApp para o cliente (abre o WhatsApp pronto)
  private whatsappService = inject(WhatsappService);

  // Cards do topo (contagens certas, vindas do /api/pedidos/dashboard)
  pedidosHoje = 0;
  totalEmPreparo = 0;

  // Blocos:
  // - Em preparo: mais recente primeiro (o que acabou de chegar fica no topo)
  // - Retirada / Entrega: mais antigo primeiro (mostra quem está esperando há mais tempo)
  pedidosEmPreparo: any[] = [];
  pedidosRetirada: any[] = [];
  pedidosAguardando: any[] = [];
  pedidosEntrega: any[] = [];

  loading = false;

  // "Atualizado às 14:32:10"
  ultimaAtualizacao: Date | null = null;

  // Pedido cujo status está sendo alterado (desativa o botão)
  atualizandoId: string | null = null;

  private assinaturas = new Subscription();

  // Segurança: recarrega a cada 1 minuto caso algum aviso se perca
  private intervalo: ReturnType<typeof setInterval> | null = null;

  // ===== ATRASO =====
  // Prazos de Admin > Configurações (minutos). Passou do máximo = atrasado.
  private configuracaoLojaService = inject(ConfiguracaoLojaService);

  private prazoEntregaMax = 0;
  private prazoRetiradaMax = 0;

  // Hora usada para calcular "há X min" (atualiza a cada 30 s)
  agora = Date.now();

  private relogio: ReturnType<typeof setInterval> | null = null;

  constructor(
    private pedidoService: PedidoService,
    private cdr: ChangeDetectorRef
  ) { }

  ngOnInit(): void {
    this.carregarPedidos();

    this.carregarPrazos();

    this.relogio = setInterval(() => {
      this.agora = Date.now();
      this.cdr.detectChanges();
    }, 30000);

    this.escutarTempoReal();

    this.intervalo = setInterval(
      () => this.carregarPedidos(),
      60000
    );
  }

  ngOnDestroy(): void {
    this.assinaturas.unsubscribe();

    if (this.intervalo) {
      clearInterval(this.intervalo);
    }

    if (this.relogio) {
      clearInterval(this.relogio);
    }
  }

  private carregarPrazos(): void {
    this.configuracaoLojaService.obterConfiguracoes().subscribe({
      next: config => {
        this.prazoEntregaMax = config.prazoEntregaMax ?? 0;
        this.prazoRetiradaMax = config.prazoRetiradaMax ?? 0;
        this.cdr.detectChanges();
      },
      error: err => console.error('Erro ao carregar prazos:', err)
    });
  }

  // =====================================================
  // ATRASO (cor do card)
  // =====================================================

  minutosDesde(pedido: any): number {
    return Math.max(
      Math.floor((this.agora - new Date(pedido.dataHora).getTime()) / 60000),
      0
    );
  }

  // 'ok' | 'atencao' (perto do prazo) | 'atrasado' (passou do prazo máximo)
  situacaoTempo(pedido: any): string {
    const prazo = pedido.tipoEntrega === 'Delivery'
      ? this.prazoEntregaMax
      : this.prazoRetiradaMax;

    if (!prazo) {
      return 'ok';
    }

    const minutos = this.minutosDesde(pedido);

    if (minutos > prazo) {
      return 'atrasado';
    }

    // Faltando 10 min (ou menos) para o prazo
    if (minutos >= prazo - 10) {
      return 'atencao';
    }

    return 'ok';
  }

  // "há 8 min" / "há 1h05"
  textoTempo(pedido: any): string {
    return `há ${this.formatarMinutos(this.minutosDesde(pedido))}`;
  }

  // Quanto passou do prazo máximo: "15 min" / "1h05"
  textoAtraso(pedido: any): string {
    const prazo = pedido.tipoEntrega === 'Delivery'
      ? this.prazoEntregaMax
      : this.prazoRetiradaMax;

    return this.formatarMinutos(Math.max(this.minutosDesde(pedido) - prazo, 0));
  }

  private formatarMinutos(minutos: number): string {
    if (minutos < 60) {
      return `${minutos} min`;
    }

    const horas = Math.floor(minutos / 60);
    const resto = String(minutos % 60).padStart(2, '0');

    return `${horas}h${resto}`;
  }

  // Pedido novo ou status alterado (em qualquer tela): recarrega na hora.
  // O debounce junta vários avisos seguidos numa única recarga.
  private escutarTempoReal(): void {
    void this.signalR.iniciarConexao();

    this.assinaturas.add(
      merge(
        this.signalR.pedidoCriado$,
        this.signalR.pedidoAtualizado$,
        this.signalR.dashboardAtualizado$
      )
        .pipe(debounceTime(500))
        .subscribe(() => this.carregarPedidos())
    );
  }

  carregarPedidos(): void {
    this.loading = true;

    forkJoin({
      resumo: this.pedidoService.getDashboard(),
      emPreparo: this.pedidoService.getPedidosPorStatus(STATUS_EM_PREPARO),
      saiu: this.pedidoService.getPedidosPorStatus(STATUS_SAIU_PARA_ENTREGA),
      aguardando: this.pedidoService.getPedidosPorStatus(STATUS_AGUARDANDO_ENTREGADOR)
    }).subscribe({
      next: ({ resumo, emPreparo, saiu, aguardando }) => {
        this.pedidosHoje = resumo.quantidadePedidosHoje ?? 0;
        this.totalEmPreparo = resumo.emPreparo ?? 0;

        this.pedidosEmPreparo = this.maisRecentesPrimeiro(emPreparo);

        this.pedidosAguardando = this.maisAntigosPrimeiro(aguardando);

        const prontosOuEmRota = this.maisAntigosPrimeiro(saiu);

        this.pedidosRetirada = prontosOuEmRota.filter(
          p => p.tipoEntrega === 'Retirada'
        );

        this.pedidosEntrega = prontosOuEmRota.filter(
          p => p.tipoEntrega === 'Delivery'
        );

        this.ultimaAtualizacao = new Date();
        this.agora = Date.now();
        this.loading = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error(err);
        this.loading = false;
        this.cdr.detectChanges();
      }
    });
  }

  private maisRecentesPrimeiro(resposta: any): any[] {
    return this.maisAntigosPrimeiro(resposta).reverse();
  }

  private maisAntigosPrimeiro(resposta: any): any[] {
    const lista: any[] = resposta?.data ?? resposta ?? [];

    return [...lista].sort(
      (a, b) => new Date(a.dataHora).getTime() - new Date(b.dataHora).getTime()
    );
  }

  // =====================================================
  // AÇÕES DOS BOTÕES
  // =====================================================

  // Em preparo -> Aguardando entregador (entrega) / Pronto para retirada
  marcarPronto(pedido: any): void {
    this.alterarStatus(
      pedido,
      pedido.tipoEntrega === 'Delivery'
        ? STATUS_AGUARDANDO_ENTREGADOR
        : STATUS_SAIU_PARA_ENTREGA
    );
  }

  // Aguardando entregador -> Saiu para entrega (aqui o cliente é avisado)
  entregarAoEntregador(pedido: any): void {
    this.alterarStatus(pedido, STATUS_SAIU_PARA_ENTREGA);
  }

  // Saiu para entrega / Pronto para retirada -> Entregue
  marcarEntregue(pedido: any): void {
    this.alterarStatus(pedido, STATUS_ENTREGUE);
  }

  // Cancelar: pede confirmação antes (não tem volta)
  async cancelarPedido(pedido: any): Promise<void> {
    if (this.atualizandoId) {
      return;
    }

    const mensagem = pedido.pixPago
      ? `Por que o pedido #${pedido.codigo} está sendo cancelado?\n\n` +
        'ATENÇÃO: este pedido já foi PAGO via PIX. ' +
        'O valor precisa ser devolvido ao cliente pelo app do banco.'
      : `Por que o pedido #${pedido.codigo} está sendo cancelado?`;

    const motivo = await this.aviso.perguntarMotivo(mensagem, {
      titulo: 'Cancelar pedido',
      motivos: MOTIVOS_CANCELAMENTO,
      textoConfirmar: 'Cancelar pedido',
      textoCancelar: 'Voltar',
      perigo: true
    });

    if (!motivo) {
      return;
    }

    this.atualizandoId = pedido.id;

    this.pedidoService.cancelarPedido(pedido.id, motivo).subscribe({
      next: () => {
        this.atualizandoId = null;
        this.carregarPedidos();
      },
      error: (err: any) => {
        console.error(err);
        this.atualizandoId = null;
        this.aviso.erro('Erro ao cancelar o pedido.');
        this.cdr.detectChanges();
      }
    });
  }

  private alterarStatus(pedido: any, status: number): void {
    if (this.atualizandoId) {
      return;
    }

    this.atualizandoId = pedido.id;

    // Abre a aba do WhatsApp já no clique; a mensagem entra depois
    const janelaWhatsapp = this.whatsappService.abrirJanelaParaStatus(status);

    this.pedidoService.atualizarStatus(pedido.id, status).subscribe({
      next: async () => {
        // Saiu para entrega / pronto: WhatsApp pronto para o cliente
        await this.whatsappService.enviarPendentes(pedido.id, janelaWhatsapp);

        this.atualizandoId = null;
        this.carregarPedidos();
      },
      error: (err: any) => {
        janelaWhatsapp?.close();
        console.error(err);
        this.atualizandoId = null;
        this.aviso.erro('Erro ao atualizar o status do pedido.');
        this.cdr.detectChanges();
      }
    });
  }

  // "📲 Avisar cliente": mensagens que nasceram sozinhas
  // (pedido recebido, em preparo depois da impressão)
  async avisarCliente(pedido: any): Promise<void> {
    const janela = this.whatsappService.abrirJanela();

    await this.whatsappService.enviarPendentes(pedido.id, janela);

    this.carregarPedidos();
  }

  // =====================================================
  // TEXTOS
  // =====================================================

  formatarHora(dataHora: string | Date | null): string {
    if (!dataHora) {
      return '';
    }

    return new Date(dataHora).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  get horaAtualizacao(): string {
    return this.ultimaAtualizacao
      ? this.ultimaAtualizacao.toLocaleTimeString('pt-BR')
      : '';
  }
}
