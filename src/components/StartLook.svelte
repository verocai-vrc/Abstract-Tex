<script lang="ts">
  // Text and colours (S17.11): how the window looks on this computer. Every choice is made at once.
  import { COLOURS, look, setColours, setTextSize, setPictures, setToolbar, setWritingLetters, TEXT_SIZES, WRITINGS } from '../lib/look.svelte';
  import { isTabStop, radioArrows } from '../lib/radios';
  import { words } from '../lib/words';
</script>

<h1 tabindex="-1">{words.lookTitle}</h1>
<section>
  <h2 id="start-look-text">{words.textSize}</h2>
  <p class="muted" id="start-look-size">{words.textSizeHint}</p>
  <div class="choices" role="radiogroup" tabindex="-1" onkeydown={radioArrows} aria-labelledby="start-look-text" aria-describedby="start-look-size">
    {#each TEXT_SIZES as size (size)}
      <label>
        <input type="radio" name="text-size" value={size} checked={look.textSize === size} tabindex={isTabStop(size, look.textSize, TEXT_SIZES) ? 0 : -1} onchange={() => void setTextSize(size)} />
        {words.percent(size)}
      </label>
    {/each}
  </div>
</section>
<section>
  <h2 id="start-look-colours">{words.coloursTitle}</h2>
  <div class="choices" role="radiogroup" tabindex="-1" onkeydown={radioArrows} aria-labelledby="start-look-colours">
    {#each COLOURS as colours (colours)}
      <label>
        <input type="radio" name="colours" value={colours} checked={look.colours === colours} tabindex={isTabStop(colours, look.colours, COLOURS) ? 0 : -1} onchange={() => void setColours(colours)} />
        {words.colours[colours]}
      </label>
    {/each}
  </div>
</section>
<section>
  <h2 id="start-look-writing">{words.writingTitle}</h2>
  <p class="muted" id="start-look-letters">{words.writingHint}</p>
  <div class="choices" role="radiogroup" tabindex="-1" onkeydown={radioArrows} aria-labelledby="start-look-writing" aria-describedby="start-look-letters">
    {#each WRITINGS as writing (writing)}
      <label class={writing}>
        <input type="radio" name="writing" value={writing} checked={look.writing === writing} tabindex={isTabStop(writing, look.writing, WRITINGS) ? 0 : -1} onchange={() => void setWritingLetters(writing)} />
        {words.writing[writing]}
      </label>
    {/each}
  </div>
</section>
<section>
  <h2 id="start-look-toolbar">{words.toolbarTitle}</h2>
  <div class="choices" role="group" aria-labelledby="start-look-toolbar">
    <label>
      <input type="checkbox" checked={look.toolbar} onchange={(event) => void setToolbar(event.currentTarget.checked)} />
      {words.toolbarShown}
    </label>
  </div>
</section>
<section>
  <h2 id="start-look-pictures">{words.picturesTitle}</h2>
  <div class="choices" role="group" aria-labelledby="start-look-pictures">
    <label>
      <input type="checkbox" checked={look.pictures} onchange={(event) => void setPictures(event.currentTarget.checked)} />
      {words.picturesShown}
    </label>
  </div>
</section>

<style>
  section {
    margin-top: 32px;
  }
  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin-top: 12px;
  }
  label {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 44px;
    padding: 0 18px;
    background: var(--bg-editor);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    cursor: pointer;
  }
  label.typewriter {
    font-family: var(--font-mono);
  }
  label:hover {
    background: var(--bg-selected);
  }
  label:has(:checked) {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    font-weight: 600;
  }
  label:focus-within {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  /* The target is the label (so this need not be 44px). Drawn here and not by the system, whose own can be white on white. */
  label input {
    appearance: none;
    flex: none;
    width: 22px;
    height: 22px;
    min-height: 0;
    padding: 0;
    border: 2px solid var(--fg-muted);
    border-radius: 50%;
    background: var(--bg-editor);
  }
  label input:checked {
    border: 7px solid var(--accent);
  }
  label input[type='checkbox'] {
    border-radius: 5px;
  }
  label input[type='checkbox']:checked {
    border: 2px solid var(--accent);
    background: var(--accent);
  }
  label input[type='checkbox']:checked::after {
    content: '✓';
    display: block;
    font: 700 16px/18px var(--font-ui);
    text-align: center;
    color: var(--accent-fg);
  }
  label input:focus-visible {
    outline: none;
  }
</style>
