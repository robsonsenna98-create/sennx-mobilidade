/**
 * Cadastro de cidade por CEP (venda da Mobilidade para outras cidades).
 *
 * Fontes (gratuitas, sem chave):
 * 1. ViaCEP — CEP -> cidade, UF, código IBGE e o bairro DAQUELE CEP.
 *    (O ViaCEP não lista todos os bairros da cidade.)
 * 2. IBGE Localidades — distritos e subdistritos do município.
 *    (O IBGE não tem lista oficial de bairros; em cidade grande os
 *    subdistritos são regiões, em cidade pequena são distritos/povoados.)
 * 3. OpenStreetMap (Nominatim + Overpass) — bairros mapeados na cidade
 *    (limites admin_level 9/10 e pontos place=suburb/neighbourhood/quarter).
 *    Depende do mapeamento da comunidade: pode faltar bairro novo ou
 *    sobrar nome popular — por isso a lista continua editável no painel.
 *
 * Nada é salvo aqui: a busca só preenche o formulário de Configurações.
 * A cidade atual (ex.: Marataízes/ES) só muda quando o dono clica em
 * "Salvar configurações".
 */

export interface CidadePorCep {
  cep: string;
  cidadeNome: string;
  uf: string;
  /** Rótulo compatível com o campo antigo: "Cidade/UF". */
  cidade: string;
  ibge: string | null;
  bairros: string[];
  fonte: {
    bairroDoCep: string | null;
    ibgeDistritos: number;
    osmBairros: number;
  };
  avisos: string[];
}

function normalizarNome(nome: string): string {
  return nome
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Remove duplicados (ignora acento/caixa) e ordena em pt-BR. */
export function dedupeBairros(nomes: Array<string | null | undefined>): string[] {
  const vistos = new Map<string, string>();
  for (const nome of nomes) {
    const limpo = String(nome ?? '').trim().replace(/\s+/g, ' ');
    if (!limpo) continue;
    const chave = normalizarNome(limpo);
    if (!vistos.has(chave)) vistos.set(chave, limpo);
  }
  return [...vistos.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

async function fetchJson(url: string, init?: RequestInit, timeoutMs = 30000): Promise<any> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function buscarIbge(ibge: string): Promise<string[]> {
  const base = `https://servicodados.ibge.gov.br/api/v1/localidades/municipios/${ibge}`;
  const [distritos, subdistritos] = await Promise.allSettled([
    fetchJson(`${base}/distritos?orderBy=nome`, undefined, 20000),
    fetchJson(`${base}/subdistritos?orderBy=nome`, undefined, 20000),
  ]);
  const nomes: string[] = [];
  for (const r of [distritos, subdistritos]) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
      for (const item of r.value) if (item?.nome) nomes.push(String(item.nome));
    }
  }
  if (distritos.status === 'rejected' && subdistritos.status === 'rejected') {
    throw new Error('IBGE indisponível');
  }
  return nomes;
}

async function buscarBairrosOsm(cep: string, cidadeNome: string, uf: string): Promise<string[]> {
  // 1) Coordenada do CEP (BrasilAPI) para achar o município no OSM sem
  // depender de busca por nome (cidade homônima em outro estado).
  let lat: number | null = null;
  let lng: number | null = null;
  try {
    const brasilApi = await fetchJson(
      `https://brasilapi.com.br/api/cep/v2/${cep}`,
      undefined,
      20000,
    );
    const coords = brasilApi?.location?.coordinates;
    lat = Number(coords?.latitude);
    lng = Number(coords?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      lat = null;
      lng = null;
    }
  } catch {
    lat = null;
    lng = null;
  }

  let areaDecl: string;
  if (lat !== null && lng !== null) {
    // Município (admin_level 8) que contém o ponto do CEP.
    areaDecl = `is_in(${lat},${lng})->.a;\narea.a["admin_level"="8"]->.cidade;`;
  } else {
    // Sem coordenada: Nominatim acha a relação do município pelo nome.
    const params = new URLSearchParams({
      q: `${cidadeNome}, ${uf}, Brasil`,
      format: 'jsonv2',
      addressdetails: '1',
      limit: '5',
      countrycodes: 'br',
    });
    const resultados = await fetchJson(
      `https://nominatim.openstreetmap.org/search?${params}`,
      { headers: { Accept: 'application/json' } },
      20000,
    );
    const candidatos = (Array.isArray(resultados) ? resultados : []).filter(
      (r: any) => r.osm_type === 'relation' || r.osm_type === 'way',
    );
    const municipio =
      candidatos.find(
        (r: any) =>
          normalizarNome(String(r.name ?? '')) === normalizarNome(cidadeNome) &&
          (r.type === 'administrative' || r.class === 'boundary'),
      ) ?? candidatos[0];
    if (!municipio) throw new Error('município não encontrado no OpenStreetMap');
    const areaId =
      municipio.osm_type === 'relation'
        ? 3600000000 + Number(municipio.osm_id)
        : 2400000000 + Number(municipio.osm_id);
    areaDecl = `area(${areaId})->.cidade;`;
  }

  // 2) Bairros dentro do limite: polígonos admin 9/10 + pontos de bairro.
  const query = `[out:json][timeout:45];
${areaDecl}
(
  relation(area.cidade)["boundary"="administrative"]["admin_level"~"^(9|10)$"]["name"];
  node(area.cidade)["place"~"^(suburb|neighbourhood|quarter)$"]["name"];
);
out tags;`;

  // Espelhos públicos do Overpass (sem chave, com CORS). O principal
  // (overpass-api.de) costuma estar lotado; tenta na ordem até um responder
  // JSON válido — espelho fora do ar devolve XML/502 e cai para o próximo.
  const endpoints = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];
  let ultimoErro: unknown = null;
  for (const endpoint of endpoints) {
    try {
      const data = await fetchJson(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query }).toString(),
        },
        60000,
      );
      // Espelho lotado às vezes devolve JSON com remark de timeout e
      // lista vazia: trata como falha e tenta o próximo espelho.
      if (data?.remark) throw new Error(String(data.remark));
      const nomes = (data?.elements ?? [])
        .map((el: any) => el?.tags?.name)
        .filter(Boolean)
        .map(String);
      if (nomes.length === 0) throw new Error('sem bairros nesta resposta');
      return nomes;
    } catch (e) {
      ultimoErro = e;
    }
  }
  throw ultimoErro instanceof Error ? ultimoErro : new Error('Overpass indisponível');
}

/**
 * CEP (8 dígitos) -> cidade/UF + lista de bairros para conferir e editar.
 * Lança erro só quando o CEP é inválido/inexistente ou o ViaCEP falha;
 * IBGE/OSM fora do ar viram aviso e a lista vem parcial.
 */
export async function buscarCidadePorCep(cepBruto: string): Promise<CidadePorCep> {
  const cep = cepBruto.replace(/\D/g, '');
  if (cep.length !== 8) throw new Error('Digite um CEP com 8 dígitos.');

  const via = await fetchJson(`https://viacep.com.br/ws/${cep}/json/`, undefined, 20000).catch(
    () => {
      throw new Error('Não consegui consultar o CEP agora (ViaCEP). Tente de novo.');
    },
  );
  if (via?.erro || !via?.localidade || !via?.uf) {
    throw new Error('CEP não encontrado. Confira os números e tente de novo.');
  }

  const cidadeNome = String(via.localidade).trim();
  const uf = String(via.uf).trim().toUpperCase();
  const ibge = via.ibge ? String(via.ibge) : null;
  const bairroDoCep = via.bairro ? String(via.bairro).trim() : null;
  const avisos: string[] = [];

  const [ibgeRes, osmRes] = await Promise.allSettled([
    ibge ? buscarIbge(ibge) : Promise.reject(new Error('sem código IBGE')),
    buscarBairrosOsm(cep, cidadeNome, uf),
  ]);

  const nomesIbge = ibgeRes.status === 'fulfilled' ? ibgeRes.value : [];
  if (ibgeRes.status === 'rejected') {
    avisos.push('IBGE não respondeu: distritos/subdistritos ficaram de fora desta busca.');
  }
  const nomesOsm = osmRes.status === 'fulfilled' ? osmRes.value : [];
  if (osmRes.status === 'rejected') {
    avisos.push(
      'OpenStreetMap não respondeu: os bairros mapeados ficaram de fora. Tente buscar de novo em alguns minutos.',
    );
  }

  // O nome da própria cidade (distrito-sede do IBGE) não é bairro.
  const bairros = dedupeBairros([bairroDoCep, ...nomesIbge, ...nomesOsm]).filter(
    (b) => normalizarNome(b) !== normalizarNome(cidadeNome),
  );
  if (bairros.length === 0) {
    avisos.push(
      'Nenhum bairro veio das fontes para esta cidade (CEP geral de município). Cadastre os bairros manualmente na lista abaixo.',
    );
  }

  return {
    cep,
    cidadeNome,
    uf,
    cidade: `${cidadeNome}/${uf}`,
    ibge,
    bairros,
    fonte: {
      bairroDoCep,
      ibgeDistritos: nomesIbge.length,
      osmBairros: nomesOsm.length,
    },
    avisos,
  };
}
