<?php

use Illuminate\Support\Facades\Route;

Route::get('/', function () {
    return response('WhatsApp Gateway - run the Node.js engine to open the panel.');
});
