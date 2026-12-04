# OBS Studio sem monitor (Xvfb), exibido no navegador via noVNC.
#
# O OBS vem do .deb oficial publicado no GitHub do projeto (inclui Fonte de
# Navegador e obs-websocket). Não usamos o PPA porque a rede do servidor não
# alcança o Launchpad. O .deb atual é feito para o Ubuntu 26.04.
FROM ubuntu:26.04

ARG OBS_VERSION=33.0.3
ARG OBS_SHA256=5056f517efafcf720047fb3848e5c04398ddbd9caea548f5e2024ed32c97689a

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=pt_BR.UTF-8 \
    LC_ALL=pt_BR.UTF-8 \
    DISPLAY=:99 \
    QT_QPA_PLATFORM=xcb

# Tela virtual, VNC, noVNC, drivers Intel VA-API e o OBS.
RUN sed -i 's/^Components: .*/Components: main restricted universe multiverse/' /etc/apt/sources.list.d/ubuntu.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl locales tzdata \
 && curl -fsSL -o /tmp/obs.deb \
      "https://github.com/obsproject/obs-studio/releases/download/${OBS_VERSION}/OBS-Studio-${OBS_VERSION}-Ubuntu-26.04-x86_64.deb" \
 && echo "${OBS_SHA256}  /tmp/obs.deb" | sha256sum -c - \
 && apt-get install -y --no-install-recommends \
      /tmp/obs.deb \
      xvfb x11vnc openbox novnc websockify supervisor \
      dbus-x11 libgl1-mesa-dri mesa-utils x11-apps \
      intel-media-va-driver-non-free vainfo \
      fonts-dejavu fonts-noto-core fonts-noto-color-emoji \
 && rm /tmp/obs.deb \
 && sed -i 's/# pt_BR.UTF-8/pt_BR.UTF-8/' /etc/locale.gen && locale-gen \
 && rm -rf /var/lib/apt/lists/*

# Janela principal do OBS sempre maximizada e sem borda na tela virtual
RUN sed -i 's#</applications>#<application class="obs" type="normal"><maximized>yes</maximized><decor>no</decor></application></applications>#' \
      /etc/xdg/openbox/rc.xml

# O OBS roda como usuário comum: a Fonte de Navegador (CEF) não funciona como root.
# A imagem do Ubuntu já vem com o usuário "ubuntu" (UID 1000); trocamos o nome.
RUN usermod -l obs -d /home/obs -m ubuntu && groupmod -n obs ubuntu \
 && mkdir -p /recordings /home/obs/.config/obs-studio /home/obs/.vnc \
 && chown -R obs:obs /recordings /home/obs

COPY supervisord.conf /etc/supervisor/conf.d/cte.conf
COPY scenes-cte.json /usr/local/share/cte/scenes-cte.json
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# 6080: noVNC (navegador) | 4455: obs-websocket
EXPOSE 6080 4455

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
