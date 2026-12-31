<?php

use Illuminate\Support\Facades\Artisan;

Artisan::command('gateway:render', function () {
    $assets = base_path('../engine/public/');
    $icon = static function (string $name): string {
        $source = file_get_contents(base_path("node_modules/lucide-static/icons/{$name}.svg"));
        return str_replace(['<svg', 'stroke-width="2"'], ['<svg aria-hidden="true"', 'stroke-width="1.75"'], $source);
    };
    foreach (['login', 'index'] as $page) {
        // Node fills these text slots from APP_NAME when serving the built pages.
        $html = view($page, [
            'icon' => $icon,
            'version' => filemtime($assets.'gateway.css'),
            'appName' => '__GATEWAY_APP_NAME__',
            'brandFirst' => '__GATEWAY_BRAND_FIRST__',
            'brandRest' => '__GATEWAY_BRAND_REST__',
        ])->render();
        if (!file_put_contents($assets.$page.'.html', $html)) {
            throw new RuntimeException("Could not write $page");
        }
    }
})->purpose('Build the two Blade pages served by the gateway');