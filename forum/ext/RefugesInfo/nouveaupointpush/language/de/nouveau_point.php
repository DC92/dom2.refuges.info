<?php
if (!defined('IN_PHPBB'))
{
    exit;
}

if (empty($lang) || !is_array($lang))
{
    $lang = array();
}

$lang = array_merge($lang, array(
    'REFUGESINFO_NOUVEAU_POINT_REFERENCE' => 'Neuer Punkt (%s)',
    'REFUGESINFO_NOUVEAU_POINT_REFERENCE_NOTYPE' => 'Neuer Punkt',
));