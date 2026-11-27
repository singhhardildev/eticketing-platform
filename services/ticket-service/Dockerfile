# syntax=docker/dockerfile:1.7
# Build stage: restore is cached on the project file alone, so a source edit does not re-download packages.
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY src/TicketService/TicketService.csproj src/TicketService/
RUN dotnet restore src/TicketService/TicketService.csproj
COPY src/ src/
RUN dotnet publish src/TicketService/TicketService.csproj -c Release -o /out --no-restore /p:UseAppHost=false

# Runtime: chiseled image (no shell, no package manager), non-root by default, compiled assemblies only.
FROM mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled
WORKDIR /app
COPY --from=build /out .
ENV ASPNETCORE_HTTP_PORTS=8080 \
    DOTNET_gcServer=0
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "TicketService.dll"]
