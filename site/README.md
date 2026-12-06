# Site da 8ON (8ondigital.com.br)

Site institucional da agência, servido pelo próprio precificador.

- `index.html`: página principal (sites, portfólio, planos, FAQ).
- `sistemas.html`: página de venda da Urna CIPA e do Canal de Denúncia (abre também em `/sistemas`).
- `img/`: imagens (logo, fotos, telas do portfólio). `og.jpg` é a imagem de compartilhamento.
- `js/`: scripts das páginas. O painel só aceita script em arquivo, nunca dentro do HTML.

## Onde abre

- No domínio `8ondigital.com.br` (e `www`, que redireciona) o site é a página inicial.
  Os domínios ficam na variável `SITE_HOSTS` (padrão: `8ondigital.com.br,www.8ondigital.com.br`).
- Em qualquer endereço do painel abre em `/site/`, por exemplo `https://3d.8ondigital.com.br/site/`.

## Mudar alguma coisa

Edite os arquivos desta pasta, envie para o GitHub e faça o deploy do serviço `precificador` no EasyPanel.
O WhatsApp dos botões é 5541987440009.
