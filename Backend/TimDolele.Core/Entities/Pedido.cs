using TimDolele.Core.Entities;
using TimDolele.Core.Enums;

public class Pedido : BaseEntity
{
    public string Codigo { get; private set; } = string.Empty;

    public DateTime DataHora { get; private set; }

    public Guid ClienteId { get; private set; }

    public Cliente? Cliente { get; private set; }

    public StatusPedido Status { get; private set; }

    public List<ItemPedido> Itens { get; private set; } = new();

    public Guid? PagamentoId { get; private set; }

    public Pagamento? Pagamento { get; private set; }

    public decimal Subtotal { get; private set; }

    public decimal Delivery { get; private set; }

    public TipoEntrega TipoEntrega { get; private set; }

    public FormaPagamento FormaPagamento { get; private set; }

    public decimal? TrocoPara { get; private set; }

    public decimal Total { get; private set; }

    // Cupom usado no pedido (opcional). O código fica guardado
    // para o histórico mesmo se o cupom for alterado depois.
    public Guid? CupomId { get; private set; }

    public string? CupomCodigo { get; private set; }

    // Desconto em R$ sobre o subtotal (não afeta a taxa de entrega)
    public decimal Desconto { get; private set; }

    // Por que o pedido foi cancelado (aparece nos detalhes do pedido)
    public string? MotivoCancelamento { get; private set; }

    public DateTime? CanceladoEm { get; private set; }

    public StatusImpressao StatusImpressao { get; private set; }

    public DateTime? DataImpressao { get; private set; }

    public int TentativasImpressao { get; private set; }

    private Pedido()
    {
    }

    public Pedido(
        Guid clienteId,
        TipoEntrega tipoEntrega,
        FormaPagamento formaPagamento,
        decimal delivery = 0,
        decimal? trocoPara = null)
    {
        ClienteId = clienteId;

        TipoEntrega = tipoEntrega;

        FormaPagamento = formaPagamento;

        TrocoPara = formaPagamento == FormaPagamento.Dinheiro
            ? trocoPara
            : null;

        DataHora = DateTime.Now;

        Delivery = tipoEntrega == TipoEntrega.Retirada
            ? 0
            : delivery;

        Status = StatusPedido.Pendente;

        StatusImpressao = StatusImpressao.NaoImpresso;

        DataImpressao = null;

        TentativasImpressao = 0;

        Codigo = Guid.NewGuid()
            .ToString()
            .Substring(0, 8)
            .ToUpper();
    }

    public void AdicionarItem(ItemPedido item)
    {
        Itens.Add(item);

        RecalcularTotais();
    }

    private void RecalcularTotais()
    {
        Subtotal = Itens.Sum(i => i.Valor);

        Total = Subtotal - Desconto + Delivery;
    }

    public void AplicarCupom(Guid cupomId, string codigo, decimal desconto)
    {
        CupomId = cupomId;
        CupomCodigo = codigo;
        Desconto = Math.Min(desconto, Subtotal);

        RecalcularTotais();
    }

    public void DefinirPagamento(Pagamento pagamento)
    {
        Pagamento = pagamento;
    }

    // ===== PIX =====

    // Pedido pago com PIX nasce esperando o pagamento
    public void AguardarPagamento()
    {
        Status = StatusPedido.AguardandoPagamento;
    }

    // PIX confirmado: o pedido vai para a loja como "Pendente".
    // Retorna false se não estava esperando pagamento.
    public bool ConfirmarPagamento()
    {
        if (Status != StatusPedido.AguardandoPagamento)
            return false;

        Status = StatusPedido.Pendente;
        DataHora = DateTime.Now;

        return true;
    }

    // Prazo do PIX acabou sem pagamento
    public bool ExpirarPagamento()
    {
        if (Status != StatusPedido.AguardandoPagamento)
            return false;

        Status = StatusPedido.PagamentoExpirado;

        return true;
    }

    public bool VisivelParaLoja =>
        Status != StatusPedido.AguardandoPagamento &&
        Status != StatusPedido.PagamentoExpirado;

    public void AtualizarStatus(StatusPedido novoStatus)
    {
        if (!VisivelParaLoja)
        {
            throw new Exception(
                "Pedido aguardando pagamento PIX não pode ter o status alterado.");
        }

        if (Status == StatusPedido.Entregue)
        {
            throw new Exception(
                "Pedido já foi entregue e não pode ser alterado.");
        }

        if (Status == StatusPedido.Cancelado)
        {
            throw new Exception(
                "Pedido já foi cancelado.");
        }

        if (novoStatus == StatusPedido.Cancelado)
        {
            Status = novoStatus;

            return;
        }

        // Caminhos permitidos:
        // Pendente -> Em preparo
        // Em preparo -> Aguardando entregador (só entrega) ou Saiu/Pronto
        // Aguardando entregador -> Saiu para entrega
        // Saiu para entrega / Pronto para retirada -> Entregue
        var permitido = (Status, novoStatus) switch
        {
            (StatusPedido.Pendente, StatusPedido.EmPreparo) => true,
            (StatusPedido.EmPreparo, StatusPedido.AguardandoEntregador) => TipoEntrega == TipoEntrega.Delivery,
            (StatusPedido.EmPreparo, StatusPedido.SaiuParaEntrega) => true,
            (StatusPedido.AguardandoEntregador, StatusPedido.SaiuParaEntrega) => true,
            (StatusPedido.SaiuParaEntrega, StatusPedido.Entregue) => true,
            _ => false
        };

        if (!permitido)
        {
            throw new Exception(
                $"Transição inválida: {Status} → {novoStatus}");
        }

        Status = novoStatus;
    }


    public void Cancelar(string motivo)
    {
        if (string.IsNullOrWhiteSpace(motivo))
        {
            throw new Exception(
                "Informe o motivo do cancelamento.");
        }

        AtualizarStatus(StatusPedido.Cancelado);

        var texto = motivo.Trim();

        MotivoCancelamento = texto.Length > 200 ? texto[..200] : texto;
        CanceladoEm = DateTime.Now;
    }


    public void ColocarNaFilaImpressao()
    {

        if (StatusImpressao == StatusImpressao.Impresso)
        {
            throw new Exception(
                "Este pedido já foi impresso.");
        }

        StatusImpressao =
            StatusImpressao.NaFila;
    }

    public void IniciarImpressao()
    {
        
        if (
            StatusImpressao != StatusImpressao.NaFila &&
            StatusImpressao != StatusImpressao.Erro)
        {
            throw new Exception(
                $"Não é possível iniciar a impressão com status {StatusImpressao}.");
        }

        StatusImpressao =
            StatusImpressao.Imprimindo;

        TentativasImpressao++;
    }

    public void MarcarComoImpresso()
    {
        if (
            StatusImpressao !=
            StatusImpressao.Imprimindo)
        {
            throw new Exception(
                "O pedido precisa estar sendo impresso antes de ser finalizado.");
        }

        StatusImpressao =
            StatusImpressao.Impresso;

        DataImpressao =
            DateTime.Now;
    }

    public void MarcarErroImpressao()
    {
        StatusImpressao =
            StatusImpressao.Erro;
    }

    public void PrepararReimpressao()
    {

        StatusImpressao =
            StatusImpressao.NaFila;

        DataImpressao = null;
    }
}