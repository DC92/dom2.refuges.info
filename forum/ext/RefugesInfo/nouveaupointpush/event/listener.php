<?php
/**
 * Déclenchement de la notification push à la création d'un point.
 * Écoute l'événement existant 'refugesinfo.ajout_point' (émis uniquement dans la
 * branche INSERT de modification_ajout_point() dans modeles/point.php).
 */

namespace RefugesInfo\nouveaupointpush\event;

use RefugesInfo\nouveaupointpush\notification\nouveau_point;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;

class listener implements EventSubscriberInterface
{
    /** @var \phpbb\db\driver\driver_interface */
    protected $db;

    /** @var \phpbb\notification\manager */
    protected $notification_manager;

    public function __construct(\phpbb\db\driver\driver_interface $db, \phpbb\notification\manager $notification_manager)
    {
        $this->db = $db;
        $this->notification_manager = $notification_manager;
    }

    static public function getSubscribedEvents()
    {
        return array(
            'refugesinfo.ajout_point' => 'ajout_point',
        );
    }

    public function ajout_point($event)
    {
        try
        {
            $data = is_array($event) ? ($event['data'] ?? null) : (isset($event['data']) ? $event['data'] : null);
            if (!is_array($data) || empty($data['id_point']))
            {
                return;
            }

            $id_point = (int) $data['id_point'];

            // Même filtre de visibilité publique que le fil /nouvelles (modeles/nouvelle.php) :
            // exclut strictement les points cachés (cache = true : cabanes non gardées à ne pas
            // divulguer) et les points modèles (modele = 1).
            $sql = 'SELECT p.id_point, p.nom, pt.nom_type
                FROM points p
                LEFT JOIN point_type pt ON pt.id_point_type = p.id_point_type
                WHERE p.id_point = ' . $id_point . '
                    AND p.modele = 0
                    AND p.cache = FALSE';
            $result = $this->db->sql_query($sql);
            $point = $this->db->sql_fetchrow($result);
            $this->db->sql_freeresult($result);

            if (!$point)
            {
                return;
            }

            global $config_wri;
            $host = (string) ($config_wri['nom_hote'] ?? '');
            if ($host === '')
            {
                $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
            }
            $host = preg_replace('/[^a-zA-Z0-9.:-]/', '', $host);
            if ($host === '')
            {
                $host = 'www.refuges.info';
            }

            // URL absolue sur l'hôte courant (ex. https://dom2.refuges.info/point/12345)
            $url = 'https://' . $host . '/point/' . $id_point;

            $type_data = array(
                'id_point'  => $id_point,
                'nom'       => (string) ($point['nom'] ?? ''),
                'nom_type'  => (string) ($point['nom_type'] ?? ''),
                'url'       => $url,
            );

            $this->notification_manager->add_notifications(
                nouveau_point::TYPE_SERVICE,
                $type_data,
                array('ignore_users' => array())
            );
        }
        catch (\Throwable $e)
        {
            // Une erreur d'envoi push ne doit JAMAIS faire échouer la création d'un point
            error_log('[RefugesInfo/nouveaupointpush] ' . $e->getMessage());
        }
    }
}