# Prosa

PWA pra conversar com quem não ouve bem: você fala ou escreve, a pessoa lê. Em pé = escrever; deitado = ler. Publicado em https://prosa.codr.studio

## Rodar
    node server.mjs            # http://localhost:8090
    docker build -t prosa . && docker run -p 8090:8090 --env-file .env prosa

## Variáveis
| Nome | Padrão | O que é |
|---|---|---|
| `PORT` | 8090 | porta |
| `SPEECH_URL` | http://localhost:8080/speech | base do Speech, com o prefixo (`SPEECH_BASE_PATH`) |
| `SPEECH_KEY` | dev-local-key | chave de consumidor do Speech (só no servidor) |
| `EVOLUTION_BASE_URL`, `EVOLUTION_INSTANCE`, `EVOLUTION_API_KEY` | vazio | Login por WhatsApp: o código de 6 dígitos sai por essa instância da Evolution API. Sem eles, ninguém de fora entra (acesso direto em localhost segue livre). |
| `DATA_DIR` | `./.data` (`/data` no Docker) | Onde ficam sessões e limites do login (`auth.json`, 0600). Monte um volume em prod. |
| `PROSA_PHONE_INTL` | vazio | `1` aceita números fora do Brasil (`+…`). Por padrão, só +55. |
| `PROSA_DEV` | vazio | `1` só em desenvolvimento: acesso direto em localhost (sem proxy) entra sem login. |
| `PROSA_DEV_OTP` | vazio | `1` só em desenvolvimento: sem Evolution, o código aparece no log. |

## Rotas
`/` automático pelo giro · `/escrever` · `/ler` · `POST /api/transcribe` · `GET /api/health`

Precisa de HTTPS (microfone no Safari). Notas ficam no localStorage do aparelho.

## Marca
Padrão da casa: `brand/prosa/src/{light,dark}` é a fonte (icon, logo, logo-h, logo-v, mask, creative) e a única coisa que se edita.
`brand/prosa/assets/{light,dark}` é **gerado** (não edite) e o servidor o expõe em `/assets/`.
- light = tinta preta sobre creme; dark = tinta creme sobre #0B0B0B; ouro #FCC732 nos dois.
- App usa o modo dark nos ícones de sistema; splash e favicon seguem `prefers-color-scheme`.

Regerar (skill brand; ela gera PNG do tema "light" da pasta, então o modo dark roda numa cópia com dark/ no lugar de light/):

    SP=1179x2556,1290x2796,1170x2532,1125x2436,1242x2688,828x1792,750x1334
    node <skill>/derive-brand.mjs brand/prosa/src brand/prosa/assets/light --bg '#FFF8E7' --icon-bg '#FFF8E7' --splash $SP
    node <skill>/derive-brand.mjs <cópia com light/=dark/ e dark/> brand/prosa/assets/dark --bg '#0B0B0B' --icon-bg '#0B0B0B' --splash $SP

## Licença
MIT — veja `LICENSE`.
