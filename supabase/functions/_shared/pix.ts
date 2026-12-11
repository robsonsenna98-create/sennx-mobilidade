// Helper de Pix (BR Code / EMV) — montagem manual, SEM API e SEM Efí.
// Mesmo padrão do catálogo FS Íntimos: o copia-e-cola é gerado em código
// a partir da chave Pix cadastrada pela central em mob_config.pagamento
// {pix_chave, pix_recebedor} e do valor da corrida.
//
// Formato EMV (Banco Central):
//   00 "01"                          — Payload Format Indicator
//   26 (00 "BR.GOV.BCB.PIX", 01 chave) — Merchant Account Information
//   52 "0000"                        — Merchant Category Code
//   53 "986"                         — Transaction Currency (BRL)
//   54 valor (2 casas, ponto)        — Transaction Amount
//   58 "BR"                          — Country Code
//   59 recebedor (máx. 25)           — Merchant Name
//   60 cidade (máx. 15)              — Merchant City
//   62 05 "***"                      — Additional Data Field (txid)
//   63 "04" + CRC16-CCITT            — CRC16 (polinômio 0x1021, init 0xFFFF)
//     calculado sobre o payload + "6304".

export interface MontarPixParams {
  /** Chave Pix cadastrada pela central (CPF, CNPJ, e-mail, telefone ou aleatória). */
  chave: string;
  /** Nome do recebedor (ex.: nome da empresa). Normalizado: sem acento, maiúsculas, máx. 25. */
  recebedor: string;
  /** Valor da cobrança em reais (sempre > 0 numa corrida). */
  valor: number;
  /** Cidade do recebedor. Normalizada, máx. 15. Padrão "Marataizes". */
  cidade?: string;
}

/**
 * Normaliza nome/cidade para o BR Code: remove acentos, passa para
 * maiúsculas, limita o tamanho e remove caracteres fora de [A-Z0-9 .\-].
 */
export function normalizarCampoPix(texto: string, maxLen: number): string {
  const semAcento = (texto ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  return semAcento
    .toUpperCase()
    .replace(/[^A-Z0-9 .\-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/** Um campo EMV: ID (2 dígitos) + tamanho (2 dígitos) + valor. */
function campoEMV(id: string, valor: string): string {
  return `${id}${String(valor.length).padStart(2, "0")}${valor}`;
}

/**
 * CRC16-CCITT (polinômio 0x1021, valor inicial 0xFFFF, sem xor final).
 * Retorna 4 dígitos hex maiúsculos.
 */
export function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** Monta o BR Code (copia-e-cola) do Pix para o valor informado. */
export function montarPixCopiaECola(params: MontarPixParams): string {
  const chave = String(params.chave ?? "").trim();
  if (!chave) throw new Error("Chave Pix não informada.");
  const valor = Number(params.valor);
  if (!Number.isFinite(valor) || valor <= 0) {
    throw new Error("Valor do Pix precisa ser maior que zero.");
  }
  const recebedor = normalizarCampoPix(params.recebedor ?? "", 25);
  if (!recebedor) throw new Error("Recebedor do Pix não informado.");
  const cidade = normalizarCampoPix(params.cidade ?? "", 15) || "MARATAIZES";

  // 26: Merchant Account Information (00 GUI + 01 chave Pix).
  const gui = campoEMV("00", "BR.GOV.BCB.PIX");
  const chavePix = campoEMV("01", chave);
  const merchantAccount = campoEMV("26", gui + chavePix);

  const payload =
    campoEMV("00", "01") +
    merchantAccount +
    campoEMV("52", "0000") +
    campoEMV("53", "986") +
    campoEMV("54", valor.toFixed(2)) +
    campoEMV("58", "BR") +
    campoEMV("59", recebedor) +
    campoEMV("60", cidade) +
    campoEMV("62", campoEMV("05", "***"));

  // 63: CRC16 sobre o payload + "6304".
  return payload + "6304" + crc16Ccitt(payload + "6304");
}
