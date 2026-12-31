<?php

use Illuminate\Support\Facades\Artisan;

Artisan::command('studio:render', function () {
    $assets = base_path('../engine/public/');
    foreach (['login', 'index'] as $page) {
        $html = view($page, ['version' => filemtime($assets.'studio.css')])->render();
        if (!file_put_contents($assets.$page.'.html', $html)) {
            throw new RuntimeException("Could not write $page");
        }
    }
})->purpose('Build the two Blade pages served by the gateway');