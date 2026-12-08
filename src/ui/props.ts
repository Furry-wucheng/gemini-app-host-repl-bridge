/** Things that keep a sparse desk company. Purely decorative. The lamp is lit in the dark theme. */
export const LAMP =
  '<svg class="prop lamp" viewBox="0 0 120 170" aria-hidden="true"><path class="beam" d="M64 64 106 40 254 170H91z"/><path class="arm" d="M34 164V88L70 32"/><path class="shade" d="m60 34 21-12 25 18-42 24z"/><path class="stand" d="M14 170a20 10 0 0 1 40 0z"/></svg>';

export const PLANT =
  '<svg class="prop plant" viewBox="0 0 120 170" aria-hidden="true"><path class="leaf" d="M58 116C30 108 14 84 16 52c24 8 40 30 42 64z"/><path class="leaf" d="M62 116c28-8 44-32 42-64-24 8-40 30-42 64z"/><path class="leaf b" d="M60 118C44 88 44 48 60 18c16 30 16 70 0 100z"/><path class="pot" d="M34 112h52l-6 58H40z"/><path class="rim" d="M30 106h60v14H30z"/></svg>';

/** Hangs from the top of the dashboard. The script places the cord and swings the unit. */
export const CEILING_LAMP =
  '<svg aria-hidden="true"><path class="cord"/><g class="unit"><path class="beam" d="M-25 30H25L420 1200H-420z"/><circle class="bulb" cy="30" r="9"/><path class="shade" d="M-28 30C-28 8-12 0 0 0s28 8 28 30z"/><path class="chain" d="M14 30v28"/><circle class="stand" cx="14" cy="60" r="4"/></g></svg>';

const CAT_SITTING =
  '<g class="pose sit"><path class="tail" d="M66 78C84 78 90 94 82 112"/><path class="fur" d="M27 84C25 56 35 42 50 42s25 14 23 42z"/><path class="white" d="M42 60a8 11 0 0 1 16 0 8 11 0 0 1-16 0zM32.5 81a7.5 4.5 0 0 1 15 0 7.5 4.5 0 0 1-15 0zM52.5 81a7.5 4.5 0 0 1 15 0 7.5 4.5 0 0 1-15 0z"/><path class="fur" d="M28 28 29 3l17 12zM72 28 71 3 54 15z"/><ellipse class="fur" cx="50" cy="29" rx="23.5" ry="19"/><ellipse class="white" cx="50" cy="38.5" rx="9" ry="6"/><path class="nose" d="M47 34.500h6l-3 3.400z"/><g class="eyes"><ellipse class="iris" cx="40" cy="27.5" rx="5" ry="5.6"/><ellipse class="iris" cx="60" cy="27.5" rx="5" ry="5.6"/><g class="look"><ellipse cx="40" cy="27.5" rx="2" ry="4.2"/><ellipse cx="60" cy="27.5" rx="2" ry="4.2"/></g></g></g>';
const CAT_ASLEEP =
  '<g class="pose nap"><path class="fur" d="M10 84C8 60 28 47 54 47c26 0 40 15 38 37z"/><path class="tail curled" d="M88 79C74 86 62 85 52 81"/><path class="fur b" d="M12 66 14 45l15 9zM48 66 46 45 31 54z"/><ellipse class="fur b" cx="30" cy="67" rx="19.5" ry="15.5"/><ellipse class="white" cx="30" cy="75" rx="7.5" ry="5"/><path class="nose" d="M27.5 71.500h5l-2.5 3z"/><path class="lid" d="M18 66q4 3.6 8 0M34 66q4 3.6 8 0"/></g>';
const CAT_LEAPING =
  '<g class="pose fly"><path class="tail" d="M22 48C8 46 0 36-6 26"/><path class="tail" d="M28 55 8 66M36 58 24 74M66 57l14 15M74 54l20 10"/><ellipse class="fur" cx="48" cy="50" rx="33" ry="14"/><path class="fur" d="M68 34 65 14l14 10zM84 28l8-16 5 18z"/><ellipse class="fur" cx="81" cy="40" rx="17" ry="14"/><ellipse class="white" cx="93" cy="45" rx="5.5" ry="4.5"/><ellipse class="iris" cx="86" cy="37" rx="3.6" ry="4.4"/><ellipse cx="87" cy="37" rx="1.6" ry="3.4"/></g>';

export const CAT = `<svg viewBox="0 0 100 90">${CAT_SITTING}${CAT_ASLEEP}${CAT_LEAPING}</svg><i class="z">z</i><i class="z">z</i>`;

export const PLANE =
  '<svg class="plane" viewBox="-24 -18 48 36"><path class="top" d="M-22-14 24 0-12 0z"/><path class="side" d="M-22 14 24 0-12 0z"/><path class="keel" d="M-12 0 24 0-14 8z"/></svg>';

export const CLOUD =
  '<span class="cloud"><svg viewBox="0 0 130 58"><path d="M36 57a20 20 0 0 1-3-39.8 27 27 0 0 1 52-5A22 22 0 1 1 98 57z"/></svg><u></u><u></u><u></u><u></u><u></u><u></u></span>';

/** What the play script moves about. It clones these, so nothing here shows by itself. */
export const TOYS = `<template id="toys">
<span class="cat sit">${CAT}</span>
${PLANE}
${CLOUD}
<svg class="bolt" viewBox="0 0 34 60"><path d="M20 0 2 34h12L8 60l24-36H19z"/></svg>
<div class="ball" aria-hidden="true"><svg viewBox="0 0 92 92"></svg></div>
</template>`;
