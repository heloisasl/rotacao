# Rotação — diário de músicas

Um app para registrar e avaliar as músicas e álbuns que você ouve. A lógica e as telas seguem o modelo de um diário de filmes (diário, notas, curtidas, lista "quero ouvir", perfil), adaptado para música.

## Como rodar

Precisa do Node.js 20 ou mais recente.

```powershell
npm install
npm start
```

Depois abra http://localhost:3000

## O que tem

| Tela | O que faz |
|---|---|
| **Início** | Atividade sua e de quem você segue, álbuns e faixas em alta, listas recentes e gêneros |
| **Busca** | Procura artistas, álbuns e faixas |
| **Álbum / Faixa** | Informações, faixas com suas notas, prévia de 30s e a parte **Comunidade**: média de todos, gráfico das notas, resenhas, quem ouviu e em quais listas aparece |
| **Artista** | Faixas mais ouvidas e discografia separada em álbuns, EPs e singles |
| **Gêneros** | Todos os gêneros, cada um com álbuns, faixas e artistas em alta |
| **Playlists** | Playlists de todo mundo. Crie, edite, reordene, marque como ranking, convide amigos e veja o histórico de alterações |
| **Membros** | Todas as pessoas cadastradas, com botão de seguir |
| **Perfil** (`#/u/usuario`) | Abas: Perfil (estatísticas), Diário, Escuta, Playlists, Quero ouvir e Rede (seguindo/seguidores) |
| **⚙ Administração** | Só a primeira conta: onde os dados estão, backup e restauração |
| **Entrar** | Login e criação de conta |

Cada registro tem data, nota de ½ a 5 estrelas, coração de curtida, resenha e a marcação "já tinha ouvido antes". Qualquer pessoa pode navegar e ler; para registrar, criar listas ou seguir é preciso ter conta.

Em qualquer álbum ou faixa, o botão **Adicionar a uma lista** mostra suas listas e deixa criar uma nova na hora.

## Escuta, amigos e sugestões

- **Histórico (aba Escuta do perfil):** grava toda música tocada por mais de 30s no player do Rotação, puxa sozinho as últimas 50 do Spotify (a cada 30 min) e aceita o **histórico completo** do Spotify (Conta → Privacidade → Baixar seus dados → arquivos `Streaming_History_Audio_*.json` ou `StreamingHistory_music_*.json`). Escutas repetidas vindas de fontes diferentes não duplicam.
- **Gráficos:** tempo ouvindo e músicas por dia (7, 30 ou 90 dias), gêneros, artistas e músicas mais ouvidas. Quem te segue vê; dá para deixar privado na própria aba.
- **Gêneros:** o servidor descobre o gênero de cada escuta pelo Deezer, em segundo plano (pelo álbum, ou pelos outros álbuns do artista).
- **Para você:** álbuns em alta dos seus 3 gêneros mais ouvidos que você ainda não ouviu, artistas parecidos com o seu mais ouvido e o que seus amigos avaliaram bem. Uma prévia aparece no Início.
- **Enviar para amigo:** em qualquer faixa ou álbum, com sua nota e o porquê. Chega em **✉ Mensagens**, com resposta em conversa. No perfil de um amigo aparecem sugestões do gênero que ele mais ouve, com botão para enviar.
- **Playlists colaborativas:** quem criou convida amigos pelo usuário; convidados adicionam, removem e reordenam faixas (só quem criou exclui a playlist). Adicionar um álbum coloca todas as faixas. Com Spotify, o botão **Tocar playlist** toca tudo em sequência.
- **Membros:** adicione alguém digitando o @usuario. Quem se segue nos dois sentidos aparece como **amigos**.
- **Tempo no site:** contado por minuto com a aba aberta e visível; só você vê (aba Escuta).

## Ouvir músicas inteiras (Spotify)

Com Spotify Premium, o Rotação vira um aparelho do Spotify: o ▶ das faixas, dos álbuns e das capas toca a música inteira num player no rodapé, com botão **★ Avaliar** para registrar o que está tocando. A página inicial também mostra o que você ouviu recentemente no Spotify, pronto para avaliar.

**Configuração (uma vez, feita pela primeira conta criada):**

1. Abra http://127.0.0.1:3000/#/spotify (sempre use `127.0.0.1`, não `localhost`: o Spotify não aceita "localhost" no login).
2. Siga os passos da página: crie um app em https://developer.spotify.com/dashboard, adicione o Redirect URI `http://127.0.0.1:3000/spotify-callback`, marque **Web API** e **Web Playback SDK**.
3. Cole o **Client ID** na página e clique em **Conectar Spotify**.
4. Para outras pessoas usarem, adicione o e-mail da conta Spotify delas em **User Management** no painel do app.

Regras atuais do Spotify para apps em modo de desenvolvimento: o dono do app precisa ter Premium, no máximo 5 pessoas cadastradas, e só funciona para contas Premium.

Como acha a mesma música: o catálogo do Rotação vem do Deezer; para tocar no Spotify ele busca pelo ISRC (faixas) ou UPC (álbuns), códigos únicos de cada gravação, e só usa nome + artista se não achar.

## Contas

- Senhas são guardadas com hash (scrypt), nunca em texto.
- A sessão dura 30 dias (cookie `HttpOnly`).
- Cada pessoa só consegue editar ou excluir os próprios registros e listas.
- Para outras pessoas usarem, hospede o app (veja abaixo) ou deixe que acessem o seu computador pela rede (ex.: `http://SEU-IP:3000` na mesma Wi-Fi).

## Onde os dados ficam

- **No seu computador:** em `data/db.json`.
- **Hospedado:** num banco PostgreSQL (Neon). Toda avaliação, escuta, playlist, mensagem e configuração é gravada no banco em menos de um segundo, e só o que mudou é enviado.
- **Histórico das playlists:** cada playlist guarda quem criou, adicionou, removeu, reordenou, renomeou, convidou ou saiu, e quando (as últimas 300 mudanças). Aparece em **Histórico de alterações**, no fim da página da playlist; quem pode editar tem o botão **↩ colocar de volta** nas faixas removidas.
- **Backup:** a conta administradora (a primeira criada) tem o ícone **⚙** no topo. Lá dá para **baixar um backup** com tudo e **restaurar** um backup (substitui todos os dados do site). O arquivo tem os dados de login de todo mundo (senhas com hash): guarde bem e não compartilhe.

## Hospedar de graça (Render + Neon)

O site fica no **Render** (grátis, sem cartão) e os dados no **Neon** (PostgreSQL grátis, não apaga por inatividade). No plano grátis do Render o site "dorme" após 15 minutos sem visitas e leva uns 30-60 segundos para acordar no primeiro acesso; os dados não são afetados.

### 1. Guarde um backup do que você já tem

Com o Rotação rodando no seu computador, entre com a sua conta, clique em **⚙** e em **Baixar backup**.

### 2. Coloque o código no GitHub

1. Crie uma conta em https://github.com (se ainda não tiver) e um repositório novo, por exemplo `rotacao` (pode ser **privado**).
2. Envie esta pasta para lá. A pasta `data/` e os backups **não vão** (estão no `.gitignore`): seus dados não ficam no GitHub.

### 3. Crie o banco no Neon

1. Crie uma conta em https://neon.tech e um projeto (região mais perto, ex.: São Paulo, se houver; senão "US East").
2. Em **Connect**, copie a **connection string** (começa com `postgresql://` e termina com `?sslmode=require`).

### 4. Crie o site no Render

1. Crie uma conta em https://render.com entrando com o GitHub.
2. **New → Blueprint**, escolha o repositório. O Render lê o arquivo `render.yaml` e cria o serviço `rotacao` no plano **Free**.
3. Quando pedir `DATABASE_URL`, cole a connection string do Neon.
4. Espere o deploy terminar. O endereço fica algo como `https://rotacao-xxxx.onrender.com`.

### 5. Leve seus dados para o site

1. Abra o endereço do site e **crie uma conta** qualquer (a primeira vira administradora).
2. Clique em **⚙ → Restaurar um backup** e escolha o arquivo do passo 1.
3. Entre de novo com a **sua conta de sempre** (usuário e senha do seu computador). Pronto: tudo está lá, e a conta provisória some.

### 6. Ajuste o Spotify

No painel do seu app em https://developer.spotify.com/dashboard:

1. Em **Redirect URIs**, adicione `https://SEU-SITE.onrender.com/spotify-callback` (pode manter o do `127.0.0.1`).
2. Em **User Management**, adicione o e-mail Spotify de cada amigo (até 5 pessoas no modo de desenvolvimento).

O Client ID já vem no backup. Também dá para definir pela variável `SPOTIFY_CLIENT_ID` no Render.

### Atualizações

Cada vez que o código mudar no GitHub, o Render publica a nova versão sozinho. Os dados ficam no Neon e não são afetados. De vez em quando, baixe um backup em **⚙** por segurança.

## Como funciona

- `server.js` é o servidor: entrega a interface, repassa as consultas para a [API pública do Deezer](https://developers.deezer.com/api) (não precisa de chave) com cache de 10 minutos, e guarda seus dados.
- `store.js` guarda os dados: arquivo `data/db.json` sem `DATABASE_URL`, ou PostgreSQL com ela (tabela `docs`, criada sozinha).
- Variáveis de ambiente: `PORT`, `DATABASE_URL`, `SPOTIFY_CLIENT_ID` (opcional), `DATA_DIR` (pasta dos dados no modo arquivo).
- `public/` é a interface (HTML, CSS e JavaScript sem framework).
