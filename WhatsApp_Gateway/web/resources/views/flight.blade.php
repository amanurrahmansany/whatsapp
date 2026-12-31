<svg class="flight" viewBox="0 0 560 370" fill="none" aria-hidden="true">
<defs>
 <linearGradient id="wing" x2=".72" y2="1"><stop stop-color="white"/><stop offset="1" stop-color="#8dfad5"/></linearGradient>
 <linearGradient id="fold" x2="1" y2=".3"><stop stop-color="#0ca781"/><stop offset="1" stop-color="#70ffd3"/></linearGradient>
 <linearGradient id="edge" x2="0" y2="1"><stop stop-color="#ffffff" stop-opacity=".45"/><stop offset="1" stop-color="#98ffe4" stop-opacity=".08"/></linearGradient>
 <radialGradient id="light"><stop stop-color="#19f2b7" stop-opacity=".25"/><stop offset="1" stop-color="#0ad596" stop-opacity="0"/></radialGradient>
</defs>
<ellipse cx="287" cy="195" rx="260" ry="180" fill="url(#light)"/>
<g transform="rotate(-18 280 190)" stroke="#62efc4">
@foreach([0,1,2] as $i)
<ellipse cx="280" cy="190" rx="{{ 180+43*$i }}" ry="{{ 87+23*$i }}" stroke-opacity="{{ .33-.1*$i }}"/>
@endforeach
<path d="M57 190a223 110 0 0 0 223 110" stroke-width="2" stroke-dasharray="4 7"/>
<circle cx="460" cy="190" r="4" fill="#99ffdf"/>
<circle cx="153" cy="280" r="4" fill="#99ffdf"/>
</g>
<g transform="rotate(7 280 180)" style="filter:drop-shadow(0 22px 18px #002e28aa)">
<path d="M139 177 403 54 258 289 231 208Z" fill="url(#fold)"/>
<path d="M258 289 274 223 403 54Z" fill="#018268"/>
<path d="M139 177Q132 174 143 169L398 52Q405 49 403 56L231 208Z" fill="url(#wing)"/>
<path d="M403 53 356 275Q355 283 348 278L268 221Z" fill="url(#wing)"/>
<path d="M268 221 403 53 231 208 258 289Z" fill="url(#fold)"/>
<path d="m268 221 135-168-144 167-1 69Z" fill="#53ebbc"/>
</g>
<g transform="translate(76 89) rotate(-11)">
<rect width="81" height="65" rx="21" fill="#136053" stroke="url(#edge)" stroke-width="2"/>
<path d="M22 27q0-7 7-7h23q7 0 7 7v12q0 7-7 7H36l-10 7v-8q-4-1-4-6Z" fill="#8bffda"/>
@foreach([32,41,50] as $x)<circle cx="{{ $x }}" cy="33" r="2.4" fill="#085446"/>@endforeach
</g>
<g transform="translate(418 220) rotate(12)">
<rect width="70" height="64" rx="20" fill="#115849" stroke="url(#edge)" stroke-width="2"/>
<path d="m15 33 9 9 17-21M30 36l6 6 18-21" stroke="#72ffcd" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
</g>
@foreach([[206,59],[488,157],[104,275],[364,320]] as [$x,$y])
<path transform="translate({{$x}} {{$y}})" d="M0-9Q1-1 8 0Q1 1 0 9Q-1 1-8 0Q-1-1 0-9" fill="#abffdc"/>
@endforeach
</svg>