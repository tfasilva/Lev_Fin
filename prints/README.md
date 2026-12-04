# Pasta `prints`

Esta pasta armazena as imagens (prints/screenshots) usadas para melhorias visuais do site **LevFin**.

## Como adicionar imagens

Coloque aqui seus arquivos de imagem (PNG, JPG, WEBP, SVG).  
Referencie no HTML usando o caminho relativo a partir da raiz do projeto:

```html
<img src="prints/sua-imagem.png" alt="Descrição da imagem">
```

## Classes CSS disponíveis (definidas em `styles.css`)

| Classe | Uso | Efeito |
|--------|-----|--------|
| `.print-thumb` | Thumb 16:9 | Card de imagem com proporção 16:9, borda e sombra |
| `.img-overlay-dark` | Sobre imagem clara | Fundo escuro + texto branco (legível) |
| `.img-overlay-light` | Sobre imagem escura | Fundo claro + texto escuro (legível) |
| `.img-overlay-soft` | Qualquer imagem | Gradiente suave escuro + texto branco |
| `.print-card` | Card com imagem | Imagem de fundo + texto sobreposto na parte inferior |
| `.print-hero` | Destaque de seção | Imagem largura total + título e descrição centralizados |
| `.print-round` | Avatar / ícone | Imagem circular 80×80px |
| `.print-placeholder` | Espaço vazio | Placeholder com tracejado quando não há imagem |
| `.print-gallery` | Galeria | Grid responsivo de imagens |
| `.print-card-title` | Título do card | Texto do título sobre imagem |
| `.print-card-subtitle` | Subtítulo do card | Texto secundário sobre imagem |

## Exemplo de uso no HTML

```html
<!-- Texto claro sobre imagem clara -->
<figure class="img-overlay-dark">
  <img src="prints/relatorio.png" alt="Relatório">
  <figcaption>Relatório mensal</figcaption>
</figure>

<!-- Texto escuro sobre imagem escura -->
<figure class="img-overlay-light">
  <img src="prints/sidebar.png" alt="Menu">
  <figcaption>Menu lateral</figcaption>
</figure>

<!-- Hero com imagem de fundo -->
<div class="print-hero">
  <img src="prints/hero.png" alt="LevFin">
  <div class="print-hero-content">
    <h2>LevFin — Controle Financeiro</h2>
    <p>Levantamentos diários e previsão de recebimentos.</p>
  </div>
</div>

<!-- Galeria de prints -->
<div class="print-gallery">
  <figure><img src="prints/img1.png" alt="Img 1"><figcaption>Legenda</figcaption></figure>
  <figure><img src="prints/img2.png" alt="Img 2"><figcaption>Legenda</figcaption></figure>
</div>
```

## Dicas de nomes de arquivo

Use nomes descritivos e sem espaços, por exemplo:
- `prints/dashboard-home.png`
- `prints/sidebar-menu.png`
- `prints/relatorio-mensal.png`
- `prints/hero-home.png`

## Paleta de cores do site

As cores estão definidas em `styles.css` (seções `:root` para modo claro e `[data-theme="dark"]` para modo escuro).  
Se uma imagem estiver em conflito com as cores do site, use as classes `.img-overlay-dark`, `.img-overlay-light` ou `.img-overlay-soft` para garantir a legibilidade do texto.
