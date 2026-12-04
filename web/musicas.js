'use strict';
const $ = id => document.getElementById(id);
const input = $('termo'), lista = $('sugestoes'), statusBusca = $('busca-status');
let sugestoes = [], ativo = -1, timer, controlador, versao = 0, adicionando = false;
const tentativas = new Map();

function elemento(tag, texto, classe) {
  const el = document.createElement(tag);
  if (texto != null) el.textContent = texto;
  if (classe) el.className = classe;
  return el;
}
async function api(url, opcoes = {}) {
  const resposta = await fetch(url, opcoes);
  const dados = await resposta.json();
  if (!resposta.ok) throw new Error(typeof dados.detail === 'string' ? dados.detail : 'Não foi possível concluir. Tente novamente.');
  return dados;
}
function duracao(segundos) {
  if (!Number.isFinite(segundos)) return '';
  return `${Math.floor(segundos / 60)}:${String(Math.floor(segundos % 60)).padStart(2, '0')}`;
}
function fechar() {
  lista.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  ativo = -1;
}
function destacar(indice) {
  ativo = indice;
  [...lista.children].forEach((el, i) => el.setAttribute('aria-selected', String(i === ativo)));
  if (ativo >= 0) {
    input.setAttribute('aria-activedescendant', `sugestao-${ativo}`);
    lista.children[ativo].scrollIntoView({block: 'nearest'});
  }
}
function mostrar() {
  lista.replaceChildren();
  sugestoes.forEach((musica, i) => {
    const item = elemento('div', null, 'resultado');
    item.id = `sugestao-${i}`;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', 'false');
    const img = elemento('img');
    img.src = musica.capa; img.alt = ''; img.loading = 'lazy';
    const texto = elemento('div', null, 'texto');
    texto.append(elemento('b', musica.titulo), elemento('span', [musica.artista, duracao(musica.duracao)].filter(Boolean).join(' · ')));
    const mais = elemento('span', '+', 'adicionar'); mais.setAttribute('aria-hidden', 'true');
    item.append(img, texto, mais);
    item.addEventListener('mousedown', e => e.preventDefault());
    item.addEventListener('click', () => adicionar(musica));
    lista.append(item);
  });
  lista.hidden = !sugestoes.length;
  input.setAttribute('aria-expanded', String(!!sugestoes.length));
}
input.addEventListener('input', () => {
  clearTimeout(timer); controlador?.abort();
  const atual = ++versao, termo = input.value.trim();
  fechar(); sugestoes = [];
  if (termo.length < 2) {statusBusca.textContent = ''; return;}
  statusBusca.textContent = 'Buscando no YouTube…';
  timer = setTimeout(async () => {
    controlador = new AbortController();
    try {
      const itens = await api(`/api/youtube/buscar?q=${encodeURIComponent(termo)}`, {signal: controlador.signal});
      if (atual !== versao) return;
      sugestoes = itens; mostrar();
      statusBusca.textContent = itens.length ? 'Escolha a gravação para preparar o karaokê.' : 'Nenhuma música encontrada. Tente incluir o artista.';
    } catch (erro) {
      if (erro.name !== 'AbortError' && atual === versao) statusBusca.textContent = erro.message;
    }
  }, 550);
});
input.addEventListener('keydown', e => {
  if (e.key === 'Escape') {++versao; clearTimeout(timer); controlador?.abort(); fechar(); statusBusca.textContent = '';}
  if (lista.hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); destacar((ativo + (e.key === 'ArrowDown' ? 1 : -1) + sugestoes.length) % sugestoes.length);
  }
  if (e.key === 'Enter' && ativo >= 0) {e.preventDefault(); adicionar(sugestoes[ativo]);}
});
document.addEventListener('click', e => {if (!e.target.closest('.busca')) fechar();});
input.addEventListener('blur', fechar);

async function adicionar(musica, botao) {
  if (adicionando) return;
  adicionando = true;
  if (botao) botao.disabled = true;
  ++versao; clearTimeout(timer); controlador?.abort(); fechar();
  $('aviso').textContent = `Adicionando “${musica.titulo}”…`;
  try {
    const resultado = await api('/api/youtube/adicionar', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({video_id: musica.id, titulo: musica.titulo})
    });
    if (resultado.trabalho) tentativas.set(resultado.trabalho, musica);
    $('aviso').textContent = resultado.pronto ? 'Esta música já está pronta na biblioteca.' : 'Música adicionada à fila. Você já pode buscar outra.';
    input.value = ''; sugestoes = []; statusBusca.textContent = '';
    await atualizar();
  } catch (erro) {$('aviso').textContent = erro.message;}
  finally {adicionando = false; if (botao) botao.disabled = false;}
}
let atualizando = false;
async function atualizar() {
  if (atualizando) return;
  atualizando = true;
  try {
    const [trabalhos, musicas] = await Promise.all([api('/api/trabalhos'), api('/api/musicas')]);
    const fila = $('fila'); fila.replaceChildren();
    $('total-fila').textContent = `${trabalhos.filter(t => ['na_fila','processando'].includes(t.estado)).length} na fila ou em andamento`;
    for (const trabalho of trabalhos) {
      const card = elemento('article', null, `cartao ${trabalho.estado}`);
      card.append(elemento('h3', trabalho.titulo));
      const progresso = elemento('progress'); progresso.max = 1; progresso.value = trabalho.progresso;
      progresso.setAttribute('aria-label', `Progresso de ${trabalho.titulo}`);
      card.append(progresso, elemento('p', trabalho.mensagem));
      if (trabalho.estado === 'erro' && tentativas.has(trabalho.id)) {
        const botao = elemento('button', 'Tentar novamente');
        botao.onclick = () => adicionar(tentativas.get(trabalho.id), botao);
        card.append(botao);
      }
      if (trabalho.estado === 'pronto') card.append(elemento('small', 'Disponível na biblioteca do jogo.'));
      fila.append(card);
    }
    if (!trabalhos.length) fila.append(elemento('p', 'As músicas escolhidas e seu progresso aparecem aqui.', 'vazio'));
    $('total-biblioteca').textContent = `${musicas.length} música${musicas.length === 1 ? '' : 's'}`;
    const biblioteca = $('biblioteca'); biblioteca.replaceChildren();
    for (const musica of musicas) {
      const card = elemento('article', null, 'cartao');
      card.append(elemento('h3', musica.titulo), elemento('small', [musica.artista, duracao(musica.duracao), musica.tem_letra ? 'Com letra' : 'Sem letra'].filter(Boolean).join(' · ')));
      biblioteca.append(card);
    }
    if (!musicas.length) biblioteca.append(elemento('p', 'Sua primeira música começa com uma busca.', 'vazio'));
  } catch (erro) {$('aviso').textContent = 'Não foi possível atualizar a fila. Verifique a conexão com o computador.';}
  finally {atualizando = false;}
}
async function acompanhar() {
  if (!document.hidden) await atualizar();
  setTimeout(acompanhar, 2500);
}
acompanhar();
